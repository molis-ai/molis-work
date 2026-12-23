import { offeredChild, allowedEditor } from "./fixtures/agent-prompts.js";
import { codingPrompts, registeredCodingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { systemTextOf } from "./fixtures/prompt-body.js";
import { reply as respond } from "./fixtures/fixture-replies.js";
import { homePrompts } from "@molis-ai/molis-work-app-local-host";
import { releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { PLUGIN_STUDIO_AGENT, PLUGIN_STUDIO_AGENT_OWNER, PLUGIN_STUDIO_INSTALL_ID, PLUGIN_STUDIO_PROMPTS,
  PLUGIN_STUDIO_REVIEWER_ROLE_ID, PLUGIN_STUDIO_ROLE_ID } from "@molis-ai/molis-work-plugin-studio";
import { replyLanguageLine } from "@molis-ai/molis-work-service-prompts";
import { replyLanguage } from "../apps/local-host/dist/product-home.js";
import { codingAgentManifest, codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

// Run real child turns. Only the Coding reviewer has permission to request a command.
// Offering the reviewer to the parent does not send the reviewer's own instructions.
for (const studio of [false, true]) test(studio
  ? "packed SDK: Plugin Studio sends the edited reviewer's own instructions on reads without adding command or write access"
  : "packed SDK: the collaborate reviewer runs a reviewed command and cannot write", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-review-register-"));
  t.after(async () => { releaseHeldHomeSqlite(home); await rm(home, { recursive: true, force: true }); });
  const plugin_id = studio ? PLUGIN_STUDIO_AGENT_OWNER : codingManifest.plugin_uuid;
  const manifest = studio ? PLUGIN_STUDIO_AGENT : codingAgentManifest;
  const role_id = studio ? PLUGIN_STUDIO_ROLE_ID : "coordinator";
  const reviewer = studio ? PLUGIN_STUDIO_REVIEWER_ROLE_ID : "coding-reviewer";
  const language = replyLanguage(studio ? "ja" : "en"), tail = replyLanguageLine(language.name);
  const prompts = studio ? homePrompts(home) : await registeredCodingPrompts(home, plugin_id);
  const key = `${plugin_id}/${reviewer}`;
  const shipped = prompts.definition(plugin_id, reviewer).body;
  const instructions = studio ? "Inspect the draft and report its first line verbatim." : shipped;
  if (studio) prompts.save(key, instructions, allowedEditor("user"));
  const evidence = studio ? "original" : "42";
  const root = await mkdtemp(join(tmpdir(), "molis-review-child-")); await writeFile(join(root, "a.txt"), "original\n");
  let parentCalls = 0, childCalls = 0; const childTools: string[][] = [];
  const modelEndpoint = await loopbackModel(t, (_url, init) => {
    const body = JSON.parse(init.body);
    const system = systemTextOf(body);
    assert.ok(system.endsWith(tail));
    if (studio) {
      assert.ok(Array.isArray(body.system) && body.system.length > 1);
      assert.ok(!body.system[0].text.includes(tail), "the cached prefix is independent of the reply language");
    }
    assert.equal(system.split(tail).length, 2);
    const child = body.messages.some((message: { role: string; content: string | { text?: string }[] }) =>
      message.role === "user" && (typeof message.content === "string" ? message.content :
        message.content.map(block => block.text ?? "").join("")).startsWith("CHECK_REVIEW"));
    if (child) {
      childCalls++;
      childTools.push((body.tools ?? []).map((tool: { name: string }) => tool.name));
      assert.equal(system.split(instructions).length, 2);
      if (studio) assert.ok(!system.includes(shipped));
      if (childCalls === 1) return respond(studio ? { name: "read", input: { path: "a.txt" } }
        : { name: "run-command", input: { executable: "node", argv: ["-e", "console.log(6*7)"] } });
      assert.ok(JSON.stringify(body.messages).includes(evidence), "reviewer sees the actual tool result");
      return respond(undefined, "Checked: " + evidence);
    }
    parentCalls++;
    assert.ok(!system.includes(instructions));
    if (parentCalls === 1) {
      assert.equal(prompts.uses(key).length, 0);
      const character = offeredChild(body.system, tools => studio ? tools.includes("read") : tools.includes("run-command"));
      const instruction = studio ? "CHECK_REVIEW: read a.txt and report." : "CHECK_REVIEW: run the check and report.";
      return respond({ name: "dispatch-subagent", input: { instruction, tools: ["read", "list", "search", "run-command", "command-output", "await-commands", "write"], character, idempotencyKey: "review-child" } });
    }
    const ref = JSON.stringify(body.messages).match(/sub-[a-z0-9-]+/)?.[0];
    if (parentCalls === 2 && ref) return respond({ name: "await-subagents", input: { refs: [ref], mode: "all", timeoutMs: 0 } });
    return respond(undefined, "Reviewer reported " + evidence);
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["b"] }) });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "5e669fe2-4e48-4164-98ee-86a4824d66b1", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture",
      ...(studio ? { prompt_cache: "best-effort" as const } : {}) }), resolveCredential: () => "test-only" });
  try {
    const host = new AgentHost({ prompts, reviews: queue }); host.register(adapter);
    const owner = { project_id: "b", plugin_id, install_id: studio ? PLUGIN_STUDIO_INSTALL_ID : "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Collaborate" });
    const handle = await host.start("prologue", { ...owner, session, directory, role_id, task: "Have the reviewer run a check." },
      { manifest, prompts: studio ? PLUGIN_STUDIO_PROMPTS : codingPrompts, authorizedDirectories: [root], reply_language: language });
    const kinds: string[] = []; const decided = new Set<string>();
    for (const deadline = Date.now() + 40_000; ;) {
      const view = await adapter.read(handle.ref);
      if (["completed", "failed", "cancelled"].includes(view.phase)) { assert.equal(view.phase, "completed", view.stop_reason ?? ""); break; }
      if (Date.now() > deadline) throw new Error("timed out: " + JSON.stringify({ view, childCalls, kinds }));
      for (const review of queue.list("b", "pending")) if (!decided.has(review.review_id)) {
        decided.add(review.review_id); kinds.push(review.kind);
        await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" });
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    // This fixture sends only the command through review.
    assert.deepEqual(kinds, studio ? [] : ["command"], "only the reviewer's command is reviewed");
    assert.equal(childCalls, 2);
    assert.ok(childTools.every(tools => tools.includes("run-command") === !studio));
    const uses = prompts.uses(key);
    assert.equal(uses.length, 1, "one child run across the initial request and tool continuation");
    assert.equal(uses[0]!.user_revision, studio ? 1 : null);
    assert.ok(uses[0]!.call_id);
    assert.ok(prompts.uses("system:agent-host/reply-language").some(use => use.call_id === uses[0]!.call_id));
    assert.equal(childTools.some(tools => tools.some(name => ["write", "edit"].includes(name))), false, "asking for write gives the reviewer nothing to write with");
    const [child] = await adapter.subagents!.list(handle.ref);
    assert.equal(child!.state, "completed"); assert.ok(child!.result!.includes(evidence));
    assert.equal(await readFile(join(root, "a.txt"), "utf8"), "original\n");
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});
