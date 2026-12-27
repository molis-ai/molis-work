/** What a round is told when it hands a small piece out in a form that does not go: the way that works, and what the helper goes without. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { createCollaborationHost } from "@molis-ai/molis-work-service-agent-host/testing";
import { asideReply } from "./fixtures/background-calls.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

type Step = string | { name: string; input: object } | ((request: CodingProviderRequest) => { name: string; input: object });

test("a Character that is none of the round's sub-tasks is answered with the way that works, and a helper's missing tools are named", { timeout: 120_000 }, async t => {
  const requests: CodingProviderRequest[] = [], helper = (key: string, more: object) => ({ name: "delegate-work", input: { subagent: { idempotencyKey: key, instruction: "HELPER_PIECE: read the list.", ...more } } });
  const script: Step[] = [
    // The runtime itself answers an id it has never seen, with every Character it has; the round's own among them is none to hand work to.
    helper("a", { character: "project:7b245a3c-cc05-432c-9fdb-b9ceb6d76de9" }),
    request => helper("b", { character: /molis-role-[\w-]+/.exec(JSON.stringify(request.messages.at(-1)))![0] }),
    // As the roles directory names another plugin's role.
    helper("c", { character: `plugin:${builtinPluginUuid("coding")}/reviewer` }),
    helper("d", { tools: ["read", "board-read", "delegate-work", "make-coffee"] }), "The list has two rows.", "Two rows.",
  ];
  const f = await codingProductHost(t, request => {
    const aside = asideReply(JSON.stringify(request));
    if (aside) return cogniaModelResponse(aside);
    requests.push(request);
    const step = script.shift() ?? "Not in the script.", next = typeof step === "function" ? step(request) : step;
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true });
  const project = f.project.project_id, sessions = `/api/plugins/${builtinPluginUuid("coding")}/sessions`;
  const { body: { session } } = await f.call<{ session: { session_id: string } }>(project, sessions, {});
  const started = await f.call<{ run: { ref: { run_id: string; session_id: string } } }>(project, `${sessions}/${session.session_id}/runs`, { task: "How long is the list?", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal((await f.ended(started.body.run.ref)).phase, "completed");
  const last = (request: CodingProviderRequest) => JSON.stringify(request.messages.slice(-2)), [, , own, elsewhere, helped, end] = requests;
  for (const refused of [own!, elsewhere!]) {
    const answer = last(refused);
    assert.doesNotMatch(answer, /storage_busy|must be named by its id/);
    for (const field of ["title", "brief", "acceptance", "role"]) assert.match(answer, new RegExp(`\\b${field}\\b`), "the form that works is named");
  }
  assert.match(JSON.stringify(helped!.messages), /HELPER_PIECE/, "the last one started a helper");
  assert.match(last(end!).replaceAll("\\", ""), /"without":\["delegate-work","make-coffee"\]/, "what it goes without, and nothing it has");
});

test("the tool shows both of its forms as calls that go, and a work's round is told whose step it stands on", { timeout: 120_000 }, async t => {
  const requests: CodingProviderRequest[] = [];
  const f = await codingProductHost(t, request => {
    const aside = asideReply(JSON.stringify(request));
    if (!aside) requests.push(request);
    return cogniaModelResponse(aside ?? "Done.");
  }, { memoryExtractAside: true });
  const project = f.project.project_id, sent = await f.call<{ work: { work_id: string } }>(project, "/api/assistant/send", { text: "Count the orders.", request_id: randomUUID(), workspace_id: f.workspaceId });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  for (const end = Date.now() + 20_000; !requests.length; await new Promise(resolve => setTimeout(resolve, 50))) assert.ok(Date.now() < end, "the round's request");
  type Shape = { properties: Record<string, Shape>; required?: string[] };
  const tool = requests[0]!.tools!.find(one => one.name === "delegate-work") as unknown as { description: string; input_schema: Shape }, { properties } = tool.input_schema;
  const [helper, assignment, ...more] = [...tool.description.matchAll(/\{"(?:subagent": \{[^}]*\}|title"[^}]*)\}/g)].map(([text]) => JSON.parse(text) as Record<string, object>);
  assert.ok(helper && assignment && !more.length, tool.description);
  assert.deepEqual(Object.keys(helper), ["subagent"]);
  assert.deepEqual(Object.keys(helper.subagent!).filter(name => !properties.subagent!.properties[name]), []);
  assert.deepEqual(properties.subagent!.required!.filter(name => !(name in helper.subagent!)), []);
  assert.deepEqual(Object.keys(assignment).filter(name => name === "subagent" || !properties[name]), []);
  for (const [form, fields] of [[helper.subagent!, ["instruction", "idempotencyKey"]], [assignment, ["title", "brief", "acceptance"]]] as const) {
    for (const field of fields) {
      const value = (form as Record<string, unknown>)[field];
      assert.ok(typeof value === "string" && value.trim(), `the example must supply ${field}`);
    }
  }
  assert.match(JSON.stringify(requests[0]!.system), /The step `work`[^-]*refused/, "the round's own step is not one to report on");
});

test("a sub-task that could not be set up says why, and only a record that could not be kept is a busy store", async () => {
  const admit = (error: Error) => createCollaborationHost({ selectPrompt: () => undefined, forRun: () => async () => undefined, onAdmitted: () => { throw error; } } as never, {} as never)
    .admitDispatch!({ parent: { run: { id: "r" }, session: { id: "s" } }, child: { session: { id: "c" } }, node: "n", tools: [] } as never);
  assert.equal((await admit(new ActionError("agent.role_not_declared", "No such role", { text_key: "common.error.invalid" })) as { code: string }).code, "agent.role_not_declared");
  assert.equal((await admit(new Error("disk")) as { code: string }).code, "agent.storage_busy");
});
