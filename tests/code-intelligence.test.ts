import { codingWithChild } from "./fixtures/coding-child.js";
import { offeredChild } from "./fixtures/agent-prompts.js";
// Code intelligence on the Host side (specs/coding-plugin/next-requirements.md A4/A4-1，用户 2026-11-12 定宿主侧):
// the executor behind the official coding pack's `coding.find-symbol`，按文件类型按需起语言服务器、会话结束关闭。

import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import { pageText } from "./fixtures/page-text.js";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { BUILTIN_LANGUAGE_SERVERS, connectLanguageServer, documentSymbols, createCodeIntelligence } from "@molis-ai/molis-work-service-code-intelligence";
import { languageServersFrom } from "@molis-ai/molis-work-service-code-intelligence/testing";
import { symbolReplies, isProtectedWorkspacePath } from "@molis-ai/molis-work-service-agent-host/testing";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";
import { testPermissionService } from "./fixtures/test-permissions.js";

/** How the Host finds a program (`agent-host-composition.ts`): absolute `PATH` entries only. */
const findProgram = (name: string): string | null => resolveLocalExecutable(name, process.env.PATH ?? "");
const textOf = (result: Awaited<ReturnType<ReturnType<typeof createCodeIntelligence>["symbolIndex"]>>): string => {
  if (typeof result !== "string") assert.fail("expected string symbolIndex output");
  return result;
};

const here = fileURLToPath(new URL(".", import.meta.url));
const fake = join(here, "fixtures/fake-lsp-server.mjs");
const overlong = join(here, "fixtures/overlong-lsp-server.mjs");

function workspace(): { readonly root: string; readonly log: string; close(): void } {
  const root = mkdtempSync(join(tmpdir(), "molis-code-intelligence-"));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/a.ts"), "export function greet(): string {\n  return 'hi';\n}\n\nexport const x = greet();\n");
  writeFileSync(join(root, "src/b.py"), "print('hi')\n");
  const log = join(root, "server.log");
  return { root, log, close: () => rmSync(root, { recursive: true, force: true }) };
}

/** 假服务器把「起了、握了手、关了」写进 log；孩子进程继承这台测试进程的环境。 */
const servers = (log: string) => {
  process.env.FAKE_LSP_LOG = log;
  return languageServersFrom({ servers: [{ extensions: [".ts", ".tsx"], command: process.execPath, args: [fake], languageId: "typescript" }] });
};

test("A4-1 语言服务器：配置写错了就拒，不静默跳过", () => {
  assert.throws(() => languageServersFrom({}), /servers list/);
  assert.throws(() => languageServersFrom({ servers: [{ command: "", extensions: [".ts"] }] }), /command/);
  assert.throws(() => languageServersFrom({ servers: [{ command: "x", extensions: [] }] }), /extensions/);
  assert.throws(() => languageServersFrom({ servers: [{ command: "x", extensions: ["ts"] }] }), /extensions/);
  assert.throws(() => languageServersFrom({ servers: [{ command: "x", extensions: [".ts"], args: ["a", 1] }] }), /args/);
  // The person's own settings file may list as many servers and extensions as they use.
  const extensions = Array.from({ length: 17 }, (_, at) => `.ext${at}`);
  assert.equal(languageServersFrom({ servers: Array.from({ length: 33 }, () => ({ command: "srv", extensions })) }).length, 33);
  const parsed = languageServersFrom({ servers: [{ command: "srv", extensions: [".TS"], args: ["--stdio"] }] });
  assert.deepEqual(parsed, [{ command: "srv", extensions: [".ts"], args: ["--stdio"] }]);
});

test("A4-1 语言服务器：帧体超过上限就拒绝，不无界等待", { timeout: 15_000 }, async () => {
  const home = workspace();
  try {
    const intelligence = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram, servers: languageServersFrom({ servers: [{ extensions: [".ts"], command: process.execPath, args: [overlong] }] }),
      rootPath: home.root, timeoutMs: 3_000 });
    await assert.rejects(intelligence.symbolIndex({ args: { path: "src/a.ts", symbol: "greet" } } as never), error => {
      assert.ok(error instanceof Error && error.cause instanceof Error);
      assert.ok(error.cause.cause instanceof Error);
      assert.match(error.cause.cause.message, /frame body of 999999999 bytes/u);
      assert.doesNotMatch(error.message, /999999999/);
      return true;
    });
  } finally { home.close(); }
});

test("A4-1 查定义与引用：按文件类型起服务器，会话结束关掉它", { timeout: 30_000 }, async () => {
  const home = workspace();
  try {
    const intelligence = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram, servers: servers(home.log), rootPath: home.root });
    const result = textOf(await intelligence.symbolIndex({ args: { path: "src/a.ts", symbol: "greet" } } as never));
    assert.match(result, /Definitions and references · greet · src\/a\.ts/);
    assert.match(result, /definition:/);
    // 假服务器把定义指在第三行第十列（0 基 2:9），引用指在两处；输出本轮目录内的相对路径，不泄宿主机绝对路径。
    assert.match(result, /src\/a\.ts:3:10/);
    assert.match(result, /references:/);
    assert.match(result, /src\/a\.ts:9:5/);
    assert.match(result, /src\/a\.ts:13:3/);
    assert.equal(result.includes(home.root), false, "host absolute root path must never leak into tool output");
    const found: string[] = [];
    let cursor: string | null = null;
    do {
      const page = JSON.parse(textOf(await intelligence.symbolIndex({ args: { path: "src/a.ts", symbol: "greet", page_size: 1, cursor } } as never)));
      found.push(...page.items);
      cursor = page.next_cursor;
    } while (cursor);
    assert.deepEqual(found, ["definition: src/a.ts:3:10", "references: src/a.ts:9:5", "references: src/a.ts:13:3"]);
    // 服务器真的起了、接了握手、开了文档。
    const log = readFileSync(home.log, "utf8").split("\n");
    assert.ok(log.includes("started"));
    assert.ok(log.includes("initialize"));
    assert.ok(log.some((line) => line.startsWith("opened:file://")));
    // 收工时把它关掉，而不是留一个进程。
    await intelligence.close();
    const after = readFileSync(home.log, "utf8");
    assert.match(after, /shutdown/);
    assert.match(after, /exited/);
  } finally { delete process.env.FAKE_LSP_LOG; home.close(); }
});

test("A4-1 只读本轮的目录；没有登记的服务器就明确拒绝", { timeout: 30_000 }, async () => {
  const home = workspace();
  try {
    const intelligence = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram, servers: servers(home.log), rootPath: home.root });
    // A real file next to the round's root: the check is about where it resolves, not about it not existing.
    const sibling = mkdtempSync(join(dirname(home.root), "molis-symbol-sibling-"));
    try {
      const outside = join(sibling, "outside.ts");
      writeFileSync(outside, "export const leaked = 1;\n");
      await assert.rejects(intelligence.symbolIndex({ args: { path: relative(home.root, outside), symbol: "x" } } as never), /outside it/);
    } finally { rmSync(sibling, { recursive: true, force: true }); }
    // .py 没有登记服务器：说清楚没有登记，不是空结果，也不是去装一个。
    await assert.rejects(intelligence.symbolIndex({ args: { path: "src/b.py", symbol: "x" } } as never), /No language server is configured.*"extension":"\.py"/);
    writeFileSync(join(home.root, "src/large.ts"), "a".repeat(2_000_001));
    await assert.rejects(intelligence.symbolIndex({ args: { path: "src/large.ts" } } as never), {
      code: "actions.input_too_large", message: /2000000/,
    });
    // 没有 path 就不猜。
    await assert.rejects(intelligence.symbolIndex({ args: { symbol: "greet" } } as never), /needs a path/);
    await intelligence.close();
    // 关掉之后不再悄悄起一个。
    await assert.rejects(intelligence.symbolIndex({ args: { path: "src/a.ts", symbol: "greet" } } as never), /closed/);
    assert.equal(existsSync(join(home.root, "src/a.ts")), true);
  } finally { delete process.env.FAKE_LSP_LOG; home.close(); }
});

test("A4-1 可选的 language-servers.json 写坏了：只关代码智能并说明原因，不打死 Agent", async () => {
  const { codeIntelligenceConfig } = await import("@molis-ai/molis-work-app-local-host/testing");
  const dir = mkdtempSync(join(tmpdir(), "molis-language-servers-broken-"));
  try {
    // No file: the built-in servers found on this machine still answer (A4-2, batch 35); nothing is downloaded.
    const none = codeIntelligenceConfig(dir);
    assert.deepEqual(none?.servers, BUILTIN_LANGUAGE_SERVERS);
    assert.equal(none?.downloadsAllowed, false);
    assert.equal(none?.problem, undefined);
    // Broken JSON: a problem, not a throw — the composition keeps starting the Agent.
    writeFileSync(join(dir, "language-servers.json"), "{ this is not json");
    const broken = codeIntelligenceConfig(dir);
    assert.equal(broken?.servers.length, 0);
    assert.equal(broken?.problem, pageText("zh")("workbench.language-server.error.settings-invalid"));
    // Valid JSON with an invalid field: same degradation, with the validation reason.
    writeFileSync(join(dir, "language-servers.json"), JSON.stringify({ downloads: "allow", servers: [] }));
    assert.equal(codeIntelligenceConfig(dir)?.problem, pageText("zh")("workbench.language-server.error.download-source"));
    // A usable file carries the servers and no problem.
    writeFileSync(join(dir, "language-servers.json"), JSON.stringify({ servers: [{ extensions: [".ts"], command: "fake-lsp" }] }));
    const usable = codeIntelligenceConfig(dir);
    // The person's entry first, so it wins for the extension it names; the built-ins after it.
    assert.deepEqual(usable?.servers.map((server) => server.command), ["fake-lsp", ...BUILTIN_LANGUAGE_SERVERS.map((server) => server.command)]);
    assert.equal(usable?.problem, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("A4-1 服务器崩溃重启后重新打开同一份文档", { timeout: 30_000 }, async () => {
  const home = workspace();
  process.env.FAKE_LSP_EXIT_AFTER_DEFINITION = "1";
  try {
    const intelligence = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram, servers: servers(home.log), rootPath: home.root });
    const first = textOf(await intelligence.symbolIndex({ args: { path: "src/a.ts", symbol: "greet" } } as never));
    assert.match(first, /Definitions and references · greet · src\/a\.ts/);
    for (let i = 0; i < 100 && !readFileSync(home.log, "utf8").includes("exited-after-definition"); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const second = textOf(await intelligence.symbolIndex({ args: { path: "src/a.ts", symbol: "greet" } } as never));
    assert.match(second, /Definitions and references · greet · src\/a\.ts/);
    const opened = readFileSync(home.log, "utf8").split("\n").filter((line) => line.startsWith("opened:file://"));
    assert.equal(opened.length, 2, "the restarted server must be told to open the unchanged document again");
    await intelligence.close();
  } finally { delete process.env.FAKE_LSP_EXIT_AFTER_DEFINITION; delete process.env.FAKE_LSP_LOG; home.close(); }
});

test("A4-1 打开的文档有上限：超过 64 个关闭最旧的", { timeout: 60_000 }, async () => {
  const home = workspace();
  process.env.FAKE_LSP_LOG = home.log;
  try {
    for (let index = 0; index < 66; index += 1) writeFileSync(join(home.root, "src", `f${index}.ts`), "export const greet = 1;\n");
    const intelligence = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram, servers: servers(home.log), rootPath: home.root });
    for (let index = 0; index < 66; index += 1) await intelligence.symbolIndex({ args: { path: `src/f${index}.ts`, symbol: "greet" } } as never);
    assert.match(readFileSync(home.log, "utf8"), /textDocument\/didClose/, "the oldest open document must be closed past the cap");
    await intelligence.close();
  } finally { delete process.env.FAKE_LSP_LOG; home.close(); }
});

test("A4-1 并发冷启动只起一个服务器；初始化途中关闭不留孤儿进程；坏帧立即销毁客户端", { timeout: 30_000 }, async () => {
  const home = workspace();
  try {
    mkdirSync(join(home.root, "src/sub"), { recursive: true });
    writeFileSync(join(home.root, "src/sub/c.ts"), "export const greet = () => 'ok';\n");
    process.env.FAKE_LSP_DELAY_INIT_MS = "120";
    const intelligence = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram, servers: servers(home.log), rootPath: home.root });
    const [first, second] = (await Promise.all([
      intelligence.symbolIndex({ args: { path: "src/a.ts", symbol: "greet" } } as never),
      intelligence.symbolIndex({ args: { path: "src/sub/c.ts", symbol: "greet" } } as never),
    ])).map(textOf) as [string, string];
    assert.match(first, /src\/a\.ts:3:10/);
    assert.match(second, /src\/sub\/c\.ts:3:10/);
    const starts = readFileSync(home.log, "utf8").split("\n").filter((line) => line === "started");
    assert.equal(starts.length, 1, "concurrent calls for the same server key share a single startup");
    await intelligence.close();

    // Closing while initialize is still in flight rejects the call and closes the spawned server.
    const inflightLog = join(home.root, "inflight.log");
    process.env.FAKE_LSP_DELAY_INIT_MS = "250";
    const closingDuringInit = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram, servers: servers(inflightLog), rootPath: home.root });
    const pending = closingDuringInit.symbolIndex({ args: { path: "src/a.ts", symbol: "greet" } } as never);
    await new Promise((resolve) => setTimeout(resolve, 40));
    await closingDuringInit.close();
    await assert.rejects(pending, /closed|ended/u);

    // Malformed LSP header poisons the client immediately and allows a subsequent call to spawn a fresh server.
    delete process.env.FAKE_LSP_DELAY_INIT_MS;
    const poisonLog = join(home.root, "poison.log");
    const recoverable = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram, servers: servers(poisonLog), rootPath: home.root, timeoutMs: 3_000 });
    process.env.FAKE_LSP_BAD_HEADER = "1";
    await assert.rejects(recoverable.symbolIndex({ args: { path: "src/a.ts", symbol: "greet" } } as never), error => {
      assert.ok(error instanceof Error && error.cause instanceof Error);
      assert.match(error.cause.message, /Content-Length|ended/u);
      assert.doesNotMatch(error.message, /Content-Length/);
      return true;
    });
    delete process.env.FAKE_LSP_BAD_HEADER;
    // Wait briefly so the newly spawned process reads clean env if needed; env is inherited at spawn time, and startLanguageServer spawns fresh!
    const recovered = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram, servers: servers(poisonLog), rootPath: home.root });
    const ok = textOf(await recovered.symbolIndex({ args: { path: "src/a.ts", symbol: "greet" } } as never));
    assert.match(ok, /src\/a\.ts:3:10/);
    await recoverable.close();
    await recovered.close();
  } finally {
    delete process.env.FAKE_LSP_DELAY_INIT_MS;
    delete process.env.FAKE_LSP_BAD_HEADER;
    delete process.env.FAKE_LSP_LOG;
    home.close();
  }
});

test("A4-1 软链根目录归一相对路径，目录外 URI 只报文件名不泄宿主机绝对路径", { timeout: 30_000 }, async () => {
  const home = workspace();
  const aliasParent = mkdtempSync(join(tmpdir(), "molis-code-intelligence-alias-"));
  const symlinkedRoot = join(aliasParent, "linked-work");
  symlinkSync(home.root, symlinkedRoot);
  try {
    const intelligence = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram, servers: servers(home.log), rootPath: symlinkedRoot });
    const inside = textOf(await intelligence.symbolIndex({ args: { path: "src/a.ts", symbol: "greet" } } as never));
    assert.match(inside, /src\/a\.ts:3:10/);
    assert.equal(inside.includes(home.root), false);
    assert.equal(inside.includes(aliasParent), false);
    await intelligence.close();

    process.env.FAKE_LSP_OVERRIDE_URI = "file:///Users/secret-host-account/private-repo/outside-target.ts";
    const outsideCheck = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram, servers: servers(home.log), rootPath: home.root });
    const outside = textOf(await outsideCheck.symbolIndex({ args: { path: "src/a.ts", symbol: "greet" } } as never));
    assert.match(outside, /outside-target\.ts:3:10 \(outside this round's directory\)/);
    assert.equal(outside.includes("secret-host-account"), false, "outside location must never leak host path segments");
    await outsideCheck.close();
  } finally {
    delete process.env.FAKE_LSP_OVERRIDE_URI;
    delete process.env.FAKE_LSP_LOG;
    rmSync(aliasParent, { recursive: true, force: true });
    home.close();
  }
});

test("A4-1 Coding 全部 5 个主角色开放 find-symbol，目录模式子角色沿系统工具上限不挂会话包工具且分派不升级越界", { timeout: 45_000 }, async (t) => {
  for (const roleId of ["reader", "planner", "reviewer", "builder"]) {
    const role = codingAgentManifest.roles.find((entry) => entry.role_id === roleId);
    assert.ok(role?.host_tools?.includes("find-symbol"), `${roleId} declares find-symbol`);
  }
  assert.equal(codingAgentManifest.subagents, undefined, "it declares no child role of its own");

  const home = workspace();
  const runtimeDir = mkdtempSync(join(tmpdir(), "molis-coding-child-symbol-"));
  let parentStep = 0;
  let parentSymbolResult = "", symbolDescription = "";
  const lookups: string[] = [];
  let childVisited = false;
  const sse = (frames: ReadonlyArray<Record<string, unknown>>) => new Response(
    frames.map((frame) => `event: ${String(frame.type)}\ndata: ${JSON.stringify(frame)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
  const callTool = (name: string, input: unknown, id: string) => sse([
    { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name, input } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ]);
  const doneText = (text: string) => sse([
    { type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ]);
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as {
      messages: Array<{ role: string; content: unknown }>;
      system?: unknown;
      tools?: Array<{ name: string; description: string }>;
    };
    const isChild = body.messages.some((message) => message.role === "user" && JSON.stringify(message.content).includes("CHILD_READ_CHECK"));
    if (isChild) {
      childVisited = true;
      assert.equal(body.tools!.some((tool) => tool.name.includes("find-symbol")), false, "workspace child does not carry session pack tools");
      return doneText("Verified src/a.ts via the child.");
    }
    parentStep += 1;
    const symbol = body.tools!.find((tool) => tool.name.includes("find-symbol"));
    symbolDescription = symbol?.description ?? "";
    const symbolTool = symbol?.name;
    assert.ok(symbolTool, "the parent receives the scoped coding.find-symbol tool");
    if (parentStep > 1) lookups.push(JSON.stringify(body.messages.at(-1)));
    if (parentStep === 1) return callTool(symbolTool, { path: "src/b.py" }, "no-server");
    if (parentStep === 2) return callTool(symbolTool, { path: "src/missing.ts" }, "missing-file");
    // A long name is looked up like any other (decision 91): it is only absent from this file.
    if (parentStep === 3) return callTool(symbolTool, { path: "src/a.ts", symbol: "notInFile".repeat(30) }, "absent-symbol");
    if (parentStep === 4) return callTool(symbolTool, { path: "src/a.ts" }, "symbol-list");
    if (parentStep === 5) return callTool(symbolTool, { path: "src/a.ts", symbol: "greet" }, "parent-sym-1");
    if (parentStep === 6) {
      parentSymbolResult = JSON.stringify(body.messages);
      const checker = offeredChild(body.system, tools => tools.includes("run-command"));
      assert.ok(checker, "the child's character ref is published in the system prompt");
      return callTool("dispatch-subagent", {
        instruction: "CHILD_READ_CHECK: inspect src/a.ts.",
        tools: ["read"],
        character: checker,
        idempotencyKey: "child-check",
        maxTurns: 2,
      }, "parent-dispatch-1");
    }
    return doneText("Parent finished.");
  });

  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["proj-sym"] }) });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "69f9c557-42a5-442c-861b-475bf17058bc", appVersion: "1.0.0" },
    storageRoot: join(runtimeDir, "sdk"),
    reviewQueue: queue,
    codeIntelligence: { findProgram, servers: servers(home.log) },
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "test-only",
  });
  try {
    const owner = { project_id: "proj-sym", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "inst-1", actor_id: "user" };
    const prompts = await registeredCodingPrompts(runtimeDir, owner.plugin_id);
    const host = new AgentHost({ prompts, reviews: queue });
    host.register(adapter);
    const directory = { canonical_path: home.root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Parent symbol + child" });
    const handle = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "Locate greet and dispatch a child." }, {
      manifest: codingWithChild(),
      prompts: codingPrompts,
      authorizedDirectories: [home.root],
    });
    for (const deadline = Date.now() + 20_000;;) {
      for (const pending of queue.list("proj-sym", "pending")) {
        await queue.respond({ review_id: pending.review_id, version: pending.reference.version, decision: "approve", actor_id: "user" });
      }
      const view = await adapter.read(handle.ref);
      if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) {
        assert.equal(view.phase, "completed", JSON.stringify(view));
        break;
      }
      if (Date.now() > deadline) assert.fail(`the round timed out in phase ${view.phase}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // CLS-01 A4: the round records which languages it could understand when it started; Python has a file but no server configured here.
    assert.deepEqual((await adapter.read(handle.ref)).frozen.code_intelligence,
      { languages: [{ language: "typescript", command: process.execPath, state: "ready", source: "this_machine" }] });
    assert.match(parentSymbolResult, /src\/a\.ts:3:10/);
    assert.equal(childVisited, true, "the child was dispatched cleanly alongside the session pack symbol tool");
    const uses = prompts.uses("system:agent-host/tool.symbol-page");
    assert.equal(uses.length, 1, "only the parent saw the paging extension");
    assert.ok(symbolDescription.endsWith(prompts.inForce("system:agent-host", "tool.symbol-page").body));
    for (const [index, suffix] of ["no-server", "no-file", "none", "list", "locations"].entries()) {
      const id = `tool.symbol.${suffix}`;
      const key = `system:agent-host/${id}`;
      assert.equal(prompts.uses(key).length, 1, `the actual parent saw ${key} once`);
      const response = lookups[index]!;
      assert.ok(response.includes(prompts.inForce("system:agent-host", id).body.replace("{{limit}}", "200")), id);
      assert.ok(!response.includes(home.root));
    }
    assert.ok(lookups[0]!.includes(".py"));
    assert.ok(lookups[2]!.includes("notInFile".repeat(30)));
    assert.ok(lookups[4]!.includes("src/a.ts:3:10"));
    assert.equal(prompts.uses("system:agent-host/tool.symbol.outside").length, 0);
  } finally {
    delete process.env.FAKE_LSP_LOG;
    await adapter.close();
    rmSync(runtimeDir, { recursive: true, force: true });
    home.close();
  }
});

test("a symbol query returns every reference and top-level symbol across pages", async () => {
  const home = workspace(), file = "src/a.ts";
  const intelligence = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), rootPath: home.root, findProgram,
    servers: [{ command: process.execPath, args: [fake, "--many-results"], extensions: [".ts"] }] });
  const query = async (args: Record<string, unknown>) => JSON.parse(textOf(await intelligence.symbolIndex({ args: { path: file, ...args } } as never)));
  try {
    const references = await query({ symbol: "greet" });
    assert.equal(references.remaining, 24);
    assert.ok(references.next_cursor);
    const more = await query({ symbol: "greet", cursor: references.next_cursor });
    assert.equal(more.remaining, 0);
    assert.equal(more.next_cursor, null);
    assert.deepEqual([references, more].flatMap(page => page.text.split("\n").filter((line: string) => line.startsWith("references:"))),
      Array.from({ length: 73 }, (_, i) => "references: src/a.ts:" + (i + 1) + ":1"));

    const first = await query({});
    assert.equal(first.remaining, 23);
    await assert.rejects(query({ symbol: "greet", cursor: first.next_cursor }), { code: "actions.input_invalid" });
    const rest = await query({ cursor: first.next_cursor });
    assert.equal(rest.next_cursor, null);
    assert.equal(rest.remaining, 0);
    assert.deepEqual([first, rest].flatMap(page => page.text.split("\n").slice(1)),
      Array.from({ length: 73 }, (_, i) => "symbol-" + i + ":" + (i + 1)));
    writeFileSync(join(home.root, file), "export const other = 1;\n");
    await assert.rejects(query({ symbol: "greet", cursor: references.next_cursor }), { code: "actions.input_invalid" });
    assert.equal((await query({ symbol: "greet" })).remaining, 0);
  } finally { await intelligence.close(); home.close(); }
});

test("M5 语言服务器：无默认 15s 请求墙钟，AbortSignal 仅取消在途单次请求且不杀健康进程，显式 timeoutMs 仍生效", { timeout: 15_000 }, async (t) => {
  const home = workspace();
  const mainGate = join(home.root, "gate-main");
  const directGate = join(home.root, "gate-direct");
  mkdirSync(mainGate, { recursive: true });
  mkdirSync(directGate, { recursive: true });
  const serverScript = join(home.root, "gated-lsp.mjs");
  writeFileSync(serverScript, [
    'import { appendFileSync, existsSync, renameSync, writeFileSync } from "node:fs";',
    'import { join } from "node:path";',
    'const [gateDir, logPath] = process.argv.slice(2);',
    'const note = (line) => appendFileSync(logPath, line + "\\n");',
    'const send = (msg) => { const b = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...msg }), "utf8"); process.stdout.write(`Content-Length: ${b.length}\\r\\n\\r\\n`); process.stdout.write(b); };',
    'let seq = 0;',
    'const waitGate = async (id, method) => {',
    '  const n = ++seq;',
    '  const tmp = join(gateDir, `${n}.ready.tmp`);',
    '  const ready = join(gateDir, `${n}.ready`);',
    '  const go = join(gateDir, `${n}.go`);',
    '  writeFileSync(tmp, JSON.stringify({ id, method }));',
    '  renameSync(tmp, ready);',
    '  while (!existsSync(go)) await new Promise((resolve) => setImmediate(resolve));',
    '};',
    'let buf = Buffer.alloc(0);',
    'process.stdin.on("data", (chunk) => {',
    '  buf = Buffer.concat([buf, chunk]);',
    '  for (;;) {',
    '    const end = buf.indexOf("\\r\\n\\r\\n");',
    '    if (end < 0) return;',
    '    const len = Number(/Content-Length: (\\d+)/i.exec(buf.subarray(0, end).toString("ascii"))?.[1]);',
    '    const start = end + 4;',
    '    if (buf.length < start + len) return;',
    '    const msg = JSON.parse(buf.subarray(start, start + len).toString("utf8"));',
    '    buf = buf.subarray(start + len);',
    '    if (msg.method === "exit") { note("exited"); process.exit(0); }',
    '    if (msg.method === "initialize") { send({ id: msg.id, result: { capabilities: { definitionProvider: true, referencesProvider: true, documentSymbolProvider: true } } }); continue; }',
    '    if (msg.method === "shutdown") { send({ id: msg.id, result: null }); continue; }',
    '    if (msg.id === undefined) continue;',
    '    void (async () => {',
    '      await waitGate(msg.id, msg.method);',
    '      if (msg.method === "textDocument/documentSymbol") {',
    '        send({ id: msg.id, result: [{ name: "greet", kind: 12, range: { start: { line: 0, character: 0 }, end: { line: 2, character: 1 } }, selectionRange: { start: { line: 0, character: 16 }, end: { line: 0, character: 21 } } }] });',
    '      } else if (msg.method === "textDocument/definition") {',
    '        send({ id: msg.id, result: [{ uri: msg.params.textDocument.uri, range: { start: { line: 2, character: 9 }, end: { line: 2, character: 14 } } }] });',
    '      } else if (msg.method === "textDocument/references") {',
    '        send({ id: msg.id, result: [] });',
    '      }',
    '    })();',
    '  }',
    '});',
    'note("started");',
  ].join("\n"));

  const makeReader = (gateDir: string) => {
    let seen = 0;
    return async (): Promise<{ id: number; method: string; release: () => void }> => {
      const n = ++seen;
      const ready = join(gateDir, `${n}.ready`);
      while (!existsSync(ready)) await new Promise<void>((resolve) => setImmediate(resolve));
      const parsed = JSON.parse(readFileSync(ready, "utf8")) as { id: number; method: string };
      return { ...parsed, release: () => writeFileSync(join(gateDir, `${n}.go`), "ok") };
    };
  };
  const nextMain = makeReader(mainGate);
  const nextDirect = makeReader(directGate);

  const spec = { extensions: [".ts"], command: process.execPath, args: [serverScript, mainGate, home.log], languageId: "typescript" } as const;
  const intelligence = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram, rootPath: home.root, servers: [spec] });
  const directChild = spawn(process.execPath, [serverScript, directGate, join(home.root, "direct.log")], { cwd: home.root, stdio: ["pipe", "pipe", "pipe"] });
  const directClient = connectLanguageServer(directChild);

  try {
    // 1) 未传 timeoutMs 时不挂默认 15s 墙钟：虚拟时钟推进 25s 后放行仍正常返回。
    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const slowCall = intelligence.symbolIndex({ args: { path: "src/a.ts" } } as never);
      const held = await nextMain();
      assert.equal(held.method, "textDocument/documentSymbol");
      t.mock.timers.tick(25_000);
      held.release();
      const listed = JSON.parse(textOf(await slowCall)) as { text: string };
      assert.match(listed.text, /greet:1/u);

      // 2) 显式传入 timeoutMs 仍按期拒绝。
      const timedReq = directClient.request("textDocument/references", { textDocument: { uri: "file:///work/src/a.ts" } }, 350);
      const timedHeld = await nextDirect();
      t.mock.timers.tick(350);
      await assert.rejects(timedReq, /within 350 ms/u);
      timedHeld.release();
    } finally {
      t.mock.timers.reset();
    }

    // 3) AbortSignal 取消在途请求：清理 pending 并以取消原因拒绝，迟到响应不污染连接，同一语言服务器进程保持存活且后续请求成功。
    const abortOne = new AbortController();
    const abortedLookup = intelligence.symbolIndex({ args: { path: "src/a.ts", symbol: "greet" }, signal: abortOne.signal } as never);
    const abortedHeld = await nextMain();
    assert.equal(abortedHeld.method, "textDocument/definition");
    abortOne.abort(new Error("cancel-inflight-symbol"));
    await assert.rejects(abortedLookup, { message: "cancel-inflight-symbol" });
    abortedHeld.release();

    const nextCall = intelligence.symbolIndex({ args: { path: "src/a.ts", symbol: "greet" } } as never);
    const defHeld = await nextMain();
    defHeld.release();
    const refHeld = await nextMain();
    refHeld.release();
    assert.match(textOf(await nextCall), /src\/a\.ts:3:10/u);
    const starts = readFileSync(home.log, "utf8").trim().split("\n").filter((line) => line === "started");
    assert.equal(starts.length, 1, "取消单次请求不得杀死或重启健康的语言服务器进程");

    // 4) documentSymbols 直连调用同样转发 AbortSignal 且不杀死底层服务器。
    const docAbort = new AbortController();
    const docPromise = documentSymbols(directClient, spec, { path: join(home.root, "src/a.ts"), text: "export const greet = 1;\n", languageId: "typescript" }, { signal: docAbort.signal });
    const docHeld = await nextDirect();
    assert.equal(docHeld.method, "textDocument/documentSymbol");
    docAbort.abort(new Error("cancel-doc-symbols"));
    await assert.rejects(docPromise, { message: "cancel-doc-symbols" });
    docHeld.release();
    assert.equal(directClient.alive, true);
  } finally {
    await directClient.close();
    try { directChild.kill("SIGKILL"); } catch { /* already exited */ }
    await intelligence.close();
    home.close();
  }
});

test("P1-10: LspClient.close() bails out immediately when server exits on shutdown and clears fallback timer on exit", { timeout: 15_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "molis-lsp-fast-exit-"));
  const script = join(dir, "fast-exit-lsp.mjs");
  writeFileSync(script, [
    'const mode = process.argv[2];',
    'const send = (msg) => { const b = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...msg }), "utf8"); process.stdout.write(`Content-Length: ${b.length}\\r\\n\\r\\n`); process.stdout.write(b); };',
    'let buf = Buffer.alloc(0);',
    'process.stdin.on("data", (chunk) => {',
    '  buf = Buffer.concat([buf, chunk]);',
    '  for (;;) {',
    '    const end = buf.indexOf("\\r\\n\\r\\n");',
    '    if (end < 0) return;',
    '    const len = Number(/Content-Length: (\\d+)/i.exec(buf.subarray(0, end).toString("ascii"))?.[1]);',
    '    const start = end + 4;',
    '    if (buf.length < start + len) return;',
    '    const msg = JSON.parse(buf.subarray(start, start + len).toString("utf8"));',
    '    buf = buf.subarray(start + len);',
    '    if (msg.method === "initialize") { send({ id: msg.id, result: { capabilities: {} } }); continue; }',
    '    if (msg.method === "shutdown") {',
    '      if (mode === "exit-on-shutdown") process.exit(0);',
    '      send({ id: msg.id, result: null });',
    '      if (mode === "reply-then-exit") process.exit(0);',
    '      continue;',
    '    }',
    '    if (msg.method === "exit") process.exit(0);',
    '  }',
    '});',
  ].join("\n"));

  const activeTimeouts = () => process.getActiveResourcesInfo().filter((resource) => resource === "Timeout").length;
  const startServer = async (mode: string) => {
    const child = spawn(process.execPath, [script, mode], { cwd: dir, stdio: ["pipe", "pipe", "pipe"] });
    const client = connectLanguageServer(child, 5_000);
    await client.request("initialize", { processId: null, rootUri: null, capabilities: {} });
    return { child, client };
  };

  try {
    for (const mode of ["exit-on-shutdown", "reply-then-exit", "exit-on-exit"]) {
      const { child, client } = await startServer(mode);
      try {
        const before = activeTimeouts();
        const startedAt = performance.now();
        await client.close();
        const elapsedMs = performance.now() - startedAt;
        assert.equal(client.alive, false, `${mode}: client must be marked dead after close`);
        assert.ok(elapsedMs < 500, `${mode}: close() hung for ${elapsedMs.toFixed(1)}ms instead of bailing out immediately`);
        assert.ok(activeTimeouts() <= before, `${mode}: close() leaked Timeout handles (${before} -> ${activeTimeouts()})`);
      } finally {
        try { child.kill("SIGKILL"); } catch { /* already exited */ }
      }
    }

    // Deterministic check under frozen timers: close() resolves on OS exit without ever firing the 1500ms fallback timer.
    const { child, client } = await startServer("exit-on-shutdown");
    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      await client.close();
      assert.equal(client.alive, false);
    } finally {
      t.mock.timers.reset();
      try { child.kill("SIGKILL"); } catch { /* already exited */ }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
