import { DRAFT_RESULT } from "../apps/local-host/dist/draft-instructions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerPluginAgentDefinitions } from "../apps/local-host/dist/plugin-instructions.js";
import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import { homeProbe } from "./fixtures/home-runtime.js";
import { draftText, ensureSystemAgentService, homePrompts } from "@molis-ai/molis-work-app-local-host";
import { promptHash } from "@molis-ai/molis-work-service-prompts";
import { allowedEditor, declarationsOf, instructionPrompt } from "./fixtures/agent-prompts.js";
import { agentHostCapabilities, type AgentDraftTextRequest, type AgentDraftTextResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { modelRuntimeFixture } from "./fixtures/plugin-model-runtime.js";

test("agent.draft-text and model.complete send the same activation's instruction and refuse a neighbour's private id", async t => {
  const f = await modelRuntimeFixture(t);
  const actions = f.probe.contexts.findLast(context => context.project_id === f.project.project_id)!.services!.actions!;
  const { definition, instruction, id } = f.probe;
  const extra = instructionPrompt("private", "Only the other install declares this.");
  const stop = registerPluginAgentDefinitions(testPluginPlatformHome(f.home), { ...definition,
    manifest: { ...definition.manifest, prompts: declarationsOf([instruction, extra]) },
    prompt_bodies: { [instruction.prompt_id]: "Other installation", private: extra.body } }, "neighbour")!;
  try {
    const draft = (prompt: string) => actions.invoke(agentHostCapabilities.draftText,
      { purpose: "Summarize", material: "Draft material", prompt, model_selection: f.selection });
    await f.result();
    await draft(instruction.prompt_id);
    const systems = f.requests.map(request => request.messages.find(message => message.role === "system")?.content);
    assert.deepEqual(systems, [instruction.body, `${DRAFT_RESULT.body}\n\n${instruction.body}`]);
    const sent = f.requests[1]!.messages.find(message => message.role === "user")!.content;
    assert.deepEqual(JSON.parse(String(sent).split("\n")[2]!), { source: "draft", purpose: "Summarize", material: "Draft material" });
    await assert.rejects(draft(extra.prompt_id), { code: "prompts.not_found" });
    assert.equal(f.requests.length, 2);
    assert.deepEqual(homePrompts(f.home).uses(`${id}/private`), []);
  } finally { stop(); }
});

for (const shared of [false, true]) test(`drafts follow each caller across restarts of ${shared ? "two contents of one installation" : "two installations"}`, async t => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "draft-activation-"));
  t.after(() => rm(homeDirectory, { recursive: true, force: true }));
  const { definition, id, instruction } = homeProbe("activation");
  const home = testPluginPlatformHome(homeDirectory), prompts = homePrompts(homeDirectory);
  const key = `${id}/${instruction.prompt_id}`, by = allowedEditor("owner");
  const input = { purpose: "Summarize", prompt: instruction.prompt_id, material: "Draft material" };
  const unexpected = async () => assert.fail("expected text inference");
  const options = { homeDirectory, env: { MOLIS_WORK_TEXT_API_KEY: "fixture", MOLIS_WORK_TEXT_BASE_URL: "https://model.example", MOLIS_WORK_TEXT_MODEL: "draft" },
    resolveInference: async () => ({
      async completeTextResult(request: import("@molis-ai/molis-work-service-agent-host").PrologueTextInput) {
        await request.beforeDispatch?.();
        return { value: request.system!, configuredModel: "draft", state: "completed",
          run_ref: { kind: "run", id: "fixture", revision: 1 }, reportedModels: [], usage: [] } as const;
      },
      completeText: unexpected, generateImages: unexpected, evaluateTypeSafe: unexpected, probeModel: unexpected,
    }) };
  const start = (name: string) => {
    const body = `Default ${name}`;
    const declaration = { ...definition, package_digest: name.repeat(64), prompt_bodies: { [input.prompt]: body } };
    const stop = registerPluginAgentDefinitions(home, declaration, shared ? "same" : name)!;
    const check = async (edit?: string) => {
      const execution = { plugin: { plugin_id: id, declaration } };
      assert.equal((await draftText(options, input, execution)).text, `${DRAFT_RESULT.body}\n\n${edit ?? body}`);
      const [use] = prompts.uses(key);
      assert.equal(use!.hash, promptHash(body));
      assert.equal(use!.user_revision, edit ? prompts.edit(key)!.revision : null);
    };
    return { check, stop };
  };
  for (const [first, second] of [["a", "b"], ["b", "a"]] as const) {
    const a = start(first);
    let b = start(second);
    try {
      await a.check(); await b.check();
      b.stop(); await a.check();
      b = start(second); await a.check(); await b.check();
      prompts.save(key, "Shared edit", by);
      await b.check("Shared edit"); await a.check("Shared edit");
      b.stop(); await a.check("Shared edit");
      b = start(second); await b.check("Shared edit"); await a.check("Shared edit");
      prompts.reset(key, by);
      await b.check(); await a.check();
      a.stop(); await b.check();
      if (shared) await assert.rejects(a.check(), { code: "prompts.not_found" }, "a stopped content cannot supply a stale default");
    } finally { a.stop(); b.stop(); }
  }
});

test("a plugin outside an action can draft a checked value or keep the model's full text and usage", async t => {
  const fixture = await modelRuntimeFixture(t);
  const actions = fixture.probe.contexts.filter(context => context.project_id === fixture.project.project_id).at(-1)?.services?.actions;
  assert.ok(actions);
  const draft = agentHostCapabilities.draftText;
  const input = { purpose: "Name this session", prompt: fixture.probe.instruction.prompt_id, material: "Review the release notes", model_selection: fixture.selection };
  const expected = { title: "Release notes" };
  const json = JSON.stringify(expected);
  let text = json;
  fixture.answer(async () => ({ text }));
  const ask = (output?: AgentDraftTextRequest["output"]) => actions.invoke(draft, output === undefined ? input : { ...input, output });

  const plain = await ask();
  const usage = plain.usage;
  assert.ok(usage && usage.input > 0 && usage.output > 0);
  assert.deepEqual(plain, { text, truncated: false, usage });
  assert.deepEqual(await ask("text"), plain);

  const schema = { type: "object", required: ["title"], properties: { title: { type: "string" } } };
  const pending = ask({ schema, name: "session_title" });
  schema.properties.title.type = "number";
  assert.deepEqual(await pending, { text, truncated: false, usage, value: expected }, "the first call owns its original schema");
  assert.deepEqual(await ask({ schema }), { text, truncated: false, usage, json_invalid: true }, "the next call checks the new schema");

  schema.properties.title.type = "string";
  text = `Here is the title:\n${json}\nReady for review.`;
  assert.deepEqual(await ask({ schema }), { text, truncated: false, usage, json_invalid: true });
  text = `\`\`\`json\n${json}\n\`\`\``;
  assert.deepEqual(await ask({ schema }), { text, truncated: false, usage, value: expected });
  text = "null";
  assert.deepEqual(await ask({ schema: { type: "null" } }), { text, truncated: false, usage, value: null });

  for (const output of ["json", { name: "session_title" }, { schema: [] }, { schema, name: "  " }]) {
    await assert.rejects(actions.invoke<unknown, AgentDraftTextResult>(draft, { ...input, output }), { code: "actions.input_invalid" });
  }
});

test("OUTT-02 draft-text keeps a cut reply and its status for plain and structured drafts", async t => {
  const homeDirectory = await mkdtemp(join(tmpdir(), "draft-text-"));
  t.after(() => rm(homeDirectory, { recursive: true, force: true }));
  const probe = homeProbe("draft-text");
  registerPluginAgentDefinitions(testPluginPlatformHome(homeDirectory), probe.definition, "draft-install");
  const text = '{"title":"Release';
  const unexpected = async () => assert.fail("draft-text must request a text result");
  const options = { homeDirectory, env: { MOLIS_WORK_TEXT_API_KEY: "fixture", MOLIS_WORK_TEXT_BASE_URL: "https://model.example", MOLIS_WORK_TEXT_MODEL: "draft" },
    resolveInference: async () => ({
      async completeTextResult() { return { value: text, kept: "truncated", configuredModel: "draft", state: "completed",
        run_ref: { kind: "run", id: "fixture", revision: 1 }, reportedModels: [], usage: [] } as const; },
      completeText: unexpected, generateImages: unexpected, evaluateTypeSafe: unexpected, probeModel: unexpected,
    }) };
  const input = { purpose: "Summarize", prompt: probe.instruction.prompt_id, material: "Release notes" };
  const ask = (output?: AgentDraftTextRequest["output"]) => draftText(options, { ...input, output }, { plugin: { plugin_id: probe.id, declaration: probe.definition } });
  assert.deepEqual(await ask(), { text, truncated: true, usage: null });
  const schema = { type: "object", required: ["title"], properties: { title: { type: "string" } } };
  assert.deepEqual(await ask({ schema }), { text, truncated: true, json_invalid: true, usage: null });
});

test("a Host draft checks its captured schema after the authority wait and honours cancellation during that wait", async t => {
  const fixture = await modelRuntimeFixture(t);
  const expected = { subject: "Design review" };
  const text = JSON.stringify(expected);
  const schema = { type: "object", properties: { subject: { type: "string" } }, required: ["subject"] };
  const name = "review_subject";
  const input = { purpose: "Summarize", prompt: fixture.probe.instruction.prompt_id, material: "Design review", model_selection: fixture.selection, output: { schema, name } };
  const options = { homeDirectory: fixture.home }, plugin = { plugin_id: fixture.probe.id, declaration: fixture.probe.definition };
  const generate = t.mock.method(ensureSystemAgentService(fixture.host, fixture.home).inference, "completeTextResult");
  fixture.answer(async () => ({ text }));

  const gate = Promise.withResolvers<void>();
  const pending = draftText(options, input, { plugin, beforeDispatch: () => gate.promise });
  schema.required.push("date");
  input.output.name = "dated_review";
  gate.resolve();
  assert.deepEqual((await pending).value, expected);
  const sent = generate.mock.calls.at(-1)?.arguments[0].structured;
  assert.deepEqual(sent?.schema.required, ["subject"], "the schema as it was when the call was made");
  assert.equal(sent?.name, name);
  assert.equal((await draftText(options, input, { plugin })).json_invalid, true);

  const controller = new AbortController();
  let dispatched = false;
  fixture.answer(async () => { dispatched = true; return { text }; });
  await assert.rejects(draftText(options, input, { plugin, signal: controller.signal, beforeDispatch: () => controller.abort() }), { name: "AbortError" });
  assert.equal(dispatched, false);
});
