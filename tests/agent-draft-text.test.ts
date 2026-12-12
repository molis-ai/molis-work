import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerPluginAgentDefinitions } from "../apps/local-host/dist/plugin-instructions.js";
import { testPluginPlatformHome } from "./fixtures/plugin-home.js";
import { homeProbe } from "./fixtures/home-runtime.js";
import { draftText, ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host";
import { agentHostCapabilities, type AgentDraftTextRequest, type AgentDraftTextResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { modelRuntimeFixture } from "./fixtures/plugin-model-runtime.js";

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
  const ask = (output?: AgentDraftTextRequest["output"]) => draftText(options, { ...input, output }, { pluginId: probe.id });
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
  const options = { homeDirectory: fixture.home }, pluginId = fixture.probe.id;
  const generate = t.mock.method(ensureSystemAgentService(fixture.host, fixture.home).inference, "completeTextResult");
  fixture.answer(async () => ({ text }));

  const gate = Promise.withResolvers<void>();
  const pending = draftText(options, input, { pluginId, beforeDispatch: () => gate.promise });
  schema.required.push("date");
  input.output.name = "dated_review";
  gate.resolve();
  assert.deepEqual((await pending).value, expected);
  const sent = generate.mock.calls.at(-1)?.arguments[0].structured;
  assert.deepEqual(sent?.schema.required, ["subject"], "the schema as it was when the call was made");
  assert.equal(sent?.name, name);
  assert.equal((await draftText(options, input, { pluginId })).json_invalid, true);

  const controller = new AbortController();
  let dispatched = false;
  fixture.answer(async () => { dispatched = true; return { text }; });
  await assert.rejects(draftText(options, input, { pluginId, signal: controller.signal, beforeDispatch: () => controller.abort() }), { name: "AbortError" });
  assert.equal(dispatched, false);
});
