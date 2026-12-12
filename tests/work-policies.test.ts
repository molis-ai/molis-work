import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, TASKBOARD_PROMPT, WORK_POLICIES } from "@molis-ai/molis-work-service-agent-host";
import { PROMPT_TABLES_SQL, PromptRegister, replyLanguageLine } from "@molis-ai/molis-work-service-prompts";
import { codingAgentManifest, codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { ASSISTANT_AGENT, ASSISTANT_PROMPTS, ASSISTANT_ROLE_ID } from "../apps/local-host/dist/assistant/assistant-agent.js";
import { builtinRegistrations } from "../apps/local-host/dist/agent-definitions/builtin-agents.js";
import { replyLanguage } from "../apps/local-host/dist/reply-language.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { allowedEditor } from "./fixtures/agent-prompts.js";
import { answeringEndingReviews } from "./fixtures/ending-review.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

type Dispatch = { system: Array<{ text: string }>; messages: unknown[]; tools: Array<{ name: string }> };
const key = ({ owner_id, prompt_id }: typeof WORK_POLICIES[number]) => `${owner_id}/${prompt_id}`;

// A real SDK loopback replay verifies exactly what reached the model. It makes no claim about how a provider would answer.
test("both work agents resolve the same independently editable policies at dispatch across languages", { timeout: 100_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-work-policies-"));
  const db = new DatabaseSync(":memory:");
  db.exec(PROMPT_TABLES_SQL);
  const register = new PromptRegister(db, { words: (_owner, prompt) => ({ title: prompt.prompt_id, purpose: "", used_by: [] }) });
  for (const owner of builtinRegistrations()) register.register(owner);
  register.register({ owner_id: codingManifest.plugin_uuid, source: { kind: "plugin", plugin_id: codingManifest.plugin_uuid,
    title: codingManifest.name, state: "enabled" }, prompts: codingPrompts });
  const editor = allowedEditor("owner");
  const requests: Dispatch[] = [];
  const endpoint = await loopbackModel(t, answeringEndingReviews(text => cogniaModelResponse(text), async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)));
    return cogniaModelResponse("Recorded.");
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const host = new AgentHost({ reviews: queue, prompts: register });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "cbfd818e-56e4-4f9d-bfb9-28afc69006ba", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"),
    reviewQueue: queue, resolveCredential: () => "fixture-only", modelConfiguration: async () => ({
      protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture", prompt_cache: "best-effort", context_tokens: 180_000,
    }) });
  host.register(adapter);
  t.after(async () => { await adapter.close(); db.close(); await rm(home, { recursive: true, force: true }); });
  const scenarios = [
    "讨论两个方案，先检查现有条件。不要修改原文件。",
    "You can use a spreadsheet if useful. Only explain the costs. Reply in French.",
    "案Bで決定しました。次の担当に最新の決定を伝えてください。",
  ];
  const languages = ["zh", "en", "ja"] as const;
  const fixtures = [
    { plugin_id: codingManifest.plugin_uuid, manifest: codingAgentManifest, prompts: codingPrompts, role_id: "builder",
      place: { directory: { canonical_path: home, realpath_verified: true } } },
    { plugin_id: ASSISTANT_PLUGIN_ID, manifest: ASSISTANT_AGENT, prompts: ASSISTANT_PROMPTS, role_id: ASSISTANT_ROLE_ID,
      place: { workspace: "business" as const } },
  ];
  const run = async (which: number, index: number, changed?: string) => {
    const { plugin_id, manifest, prompts, role_id, place } = fixtures[which]!;
    const owner = { project_id: "policy", plugin_id, install_id: "fixture", actor_id: editor.actor_id };
    const task = scenarios[index % scenarios.length]!, lang = replyLanguage(languages[index % languages.length]!);
    const session = await adapter.createSession({ ...owner, ...place, role_id, title: "Policy replay" });
    const before = requests.length;
    const handle = await host.start("prologue", { ...owner, ...place, session, role_id, task }, {
      manifest, prompts, authorizedDirectories: [home], reply_language: lang,
      actions: async () => ({ discover: async () => [], invoke: async () => assert.fail("unexpected action") }),
    });
    const view = await new Promise<AgentRunView>(resolve => {
      const off = adapter.observe(handle.ref, value => {
        if (["completed", "failed", "cancelled", "stopped"].includes(value.phase)) { queueMicrotask(() => off()); resolve(value); }
      });
    });
    assert.equal(view.phase, "completed", view.stop_reason);
    assert.equal(requests.length, before + 1);
    const wire = requests[before]!, system = wire.system.map(block => block.text).join("\n");
    const tail = replyLanguageLine(lang.name);
    assert.equal(system.split(tail).length, 2);
    assert.ok(wire.system.at(-1)!.text.endsWith(tail));
    assert.ok(!wire.system[0]!.text.includes(tail));
    assert.equal(system.split(TASKBOARD_PROMPT.body).length, 2);
    assert.ok(!system.includes(task) && JSON.stringify(wire.messages).includes(task));
    for (const part of WORK_POLICIES) {
      const edited = changed === key(part);
      const effective = edited ? `Personal rule — ${changed}` : part.body;
      assert.equal(system.split(effective).length, 2, key(part));
      if (edited) assert.ok(!system.includes(part.body));
      const frozen = view.frozen.prompts.filter(p => p.owner_id === part.owner_id && p.prompt_id === part.prompt_id);
      assert.equal(frozen.length, 1);
      assert.equal(frozen[0]!.user_revision !== undefined, edited);
      assert.equal(register.uses(key(part))[0]!.user_revision, frozen[0]!.user_revision ?? null);
    }
    assert.deepEqual(view.frozen.host_tools, manifest.roles.find(role => role.role_id === role_id)!.host_tools);
    return { prefix: wire.system[0]!.text, tools: wire.tools };
  };
  const initial = [];
  for (const which of fixtures.keys()) {
    const baseline = await run(which, 0);
    initial.push(baseline);
    for (const index of [1, 2]) assert.deepEqual(await run(which, index), baseline);
  }
  for (const [index, part] of WORK_POLICIES.entries()) {
    const changed = key(part);
    register.save(changed, `Personal rule — ${changed}`, editor);
    for (const which of fixtures.keys()) {
      const wire = await run(which, index + which, changed);
      assert.deepEqual(wire.tools, initial[which]!.tools);
      assert.equal(wire.prefix.replace(`Personal rule — ${changed}`, part.body), initial[which]!.prefix);
    }
    register.reset(changed, editor);
    for (const which of fixtures.keys()) assert.deepEqual(await run(which, index + which + 1), initial[which]);
  }
});
