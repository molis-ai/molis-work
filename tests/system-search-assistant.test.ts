import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { formActions } from "@molis-ai/molis-work-plugin-form";
import { SEARCH_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/search";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import { AssistantService } from "@molis-ai/molis-work-app-local-host/testing";
import { assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { compactionAnswer } from "./fixtures/connector-assistant-model.js";
import { roundPointers } from "./fixtures/round-parts.js";
import { answeringTitles } from "./fixtures/background-calls.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 600; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 25)); }
  throw new Error(`Expected ${what} not reached`);
}

/** One Anthropic-style streamed reply: a tool call, or text. */
function reply(tool?: { name: string; input: unknown }, text = "Done."): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: tool ? { type: "tool_use", id: `call-${Math.random().toString(36).slice(2)}`, name: tool.name, input: {} } : { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } : { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

test("an Assistant round on the real Host finds the capability, searches unopened content and reads the hit through its owner", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "system-search-assistant-run-"));
  const project = await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "助理检索实操", actor_id: "owner" }));
  const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const local = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const owner = await local.localPersonContext(reference);
  const form = (await local.actionClient(reference).invoke(owner, formActions.create, { title: "供应商准入问卷" }) as { form: { id: string; version: number } }).form;
  await local.actionClient(reference).invoke(owner, formActions.update, { id: form.id, read_version: form.version, description: "准入前需要核对营业执照与银行账户" });

  const requests: any[] = [], pages: string[] = [];
  /** The model turn after the directory was read. */
  let turn = 0, searched = Infinity;
  const script: Array<(body: any) => Response> = [
    body => {
      assert.ok(roundPointers(JSON.stringify(body)).has("capabilities"));
      return reply({ name: "read-round-text", input: { id: "capabilities", offset: 0 } });
    },
    function directory(body) {
      const result = body.messages.at(-1).content.find((part: { type: string }) => part.type === "tool_result");
      const page = JSON.parse(result.content) as { text: string; next: number | null };
      pages.push(page.text);
      // The whole directory is more than one answer may carry. Each page is complete and the next starts where it ended.
      if (page.next !== null) {
        assert.equal(page.next, pages.join("").length);
        script.splice(turn, 0, directory);
        return reply({ name: "read-round-text", input: { id: "capabilities", offset: page.next } });
      }
      const text = pages.join(""), { available } = JSON.parse(text.slice(text.indexOf("{")));
      assert.ok(available.some((row: { provider_id: string; reads?: Record<string, string> }) => row.provider_id === SEARCH_PROVIDER_ID && row.reads?.["search.query"]));
      searched = turn;
      return reply({ name: "find-capabilities", input: { provider_id: SEARCH_PROVIDER_ID } });
    },
    body => {
      assert.ok(JSON.stringify(body.messages).includes("search.query"), "search is found in the Assistant's directory");
      return reply({ name: "read-capability", input: { capability_id: "search.query", provider_id: SEARCH_PROVIDER_ID, input: { query: "营业执照" } } });
    },
    body => {
      const text = JSON.stringify(body.messages);
      assert.ok(text.includes("供应商准入问卷"), "the search result reaches the model");
      return reply({ name: "read-capability", input: { capability_id: "form.subject.read", provider_id: "320281a5-951e-4d88-8059-982a0578e75e", input: { subject_id: form.id } } });
    },
    body => {
      assert.ok(JSON.stringify(body.messages).includes("银行账户"), "the owner's current text reaches the model");
      return reply(undefined, "找到了：供应商准入问卷，要求核对营业执照与银行账户。");
    },
  ];
  let compactions = 0;
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    // A growing installed directory can trigger real compaction between tool calls. The compactor keeps the passage the next step needs:
    // the round's capability directory before the search, the search result after it. It must still reach the next foreground turn.
    const selection = compactionAnswer(body, turn <= searched ? "search.query" : "供应商准入问卷", { context: true });
    if (selection !== undefined) { compactions++; return reply(undefined, selection); }
    requests.push(body);
    return (script[turn++] ?? (() => reply()))(body);
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), agentHost = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "c42cc842-680b-4a87-873e-67e96d998eb2", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  agentHost.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => agentHost,
    authority: async work => assistantRoundActions(local, work, () => store.disabledActions("web-user")),
    projectTitle: async () => project.display_name, timeZone: "Asia/Shanghai" }, "web-user");
  try {
    const sent = await service.send({ text: "帮我找一下哪里提到了营业执照", request_id: "req-search-0001" }, { project_ref: reference });
    assert.equal(sent.outcome, "started");
    const done = await until(async () => { const view = await service.read(sent.work.work_id); return ["completed", "failed"].includes(view.work.state) ? view : undefined; }, "round end");
    assert.equal(done.work.state, "completed", JSON.stringify(done.rounds.at(-1)?.activity));
    const steps = done.rounds[0]!.activity;
    assert.deepEqual(steps.filter(item => item.verb === "compact").map(item => item.state), Array(compactions).fill("completed"));
    const actions = steps.filter(item => item.verb !== "compact");
    assert.deepEqual(actions.map(item => [item.verb, item.state, item.read_material_id, item.capability_id]), [
      ...pages.map(() => ["read", "completed", "capabilities", undefined]),
      ["lookup", "completed", undefined, undefined],
      ["read", "completed", undefined, "search.query"],
      ["read", "completed", undefined, "form.subject.read"],
    ]);
    assert.equal(done.reviews.length, 0, "searching and reading ask the person nothing");
    assert.equal(requests.length, script.length);
  } finally {
    service.continuations.close(); await adapter.close();
    await local.close();
    await rm(home, { recursive: true, force: true });
  }
});
