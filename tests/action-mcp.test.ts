import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { pageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { actionMcpToolName, createActionMcpPorts, handleMcpMessage, molisWorkActionToolName, MOLIS_WORK_ACTION_TOOL_PREFIX } from "@molis-ai/molis-work-app-mcp";
import { ActionError, type ActionCallContext, type ActionClient, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";

const context: ActionCallContext = { actor_id: "alice", project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["read"] };
const definition: ActionDefinition = { capability_id: "test:words", operation: "query",
  action: { title: "分词", description: "返回文本中的单词", kind: "query", effect: "read", scope: "project", audiences: ["mcp"],
    permissions: ["read"], subject_kinds: [], input_schema: { type: "string", minLength: 1 },
    output_schema: { type: "array", items: { type: "string" } } } };

test("MCP adapts scalar and array contracts without inventing a session or accepting authority in metadata", async () => {
  const service = new ActionService();
  let seen: ActionCallContext | undefined;
  const dispose = service.registerProvider({ provider: { provider_id: "words", title: "Words", kind: "system" },
    definitions: [definition], handlers: [{ ...definition, handle: (caller, text) => { seen = caller; return (text as string).split(" "); } }] });
  let caller = context;
  const ports = createActionMcpPorts({ service, context: () => caller, serverInfo: { name: "actions", version: "1" } });
  const name = (await ports.tools)[0]!.name;
  assert.equal((await ports.tools)[0]!.inputSchema.type, "object");
  assert.equal((await ports.tools)[0]!.outputSchema!.type, "object");
  const call = (args: Record<string, unknown>) => handleMcpMessage({ id: 4, method: "tools/call",
    params: { name, arguments: args, _meta: { threadId: "stolen-session", actor_id: "mallory", project_id: "other" } } }, ports);
  const success = await call({ input: "hello world" });
  assert.deepEqual(success!.result, { isError: false, content: [{ type: "text", text: '{"result":["hello","world"]}' }],
    structuredContent: { result: ["hello", "world"] } });
  assert.equal(seen!.actor_id, "alice");
  assert.equal(seen!.project_id, "p");
  assert.equal(seen!.audience, "mcp");
  for (const args of [{ input: 42 }, { input: "", actor_id: "mallory" }, {}]) {
    assert.equal(((await call(args))!.result as { isError: boolean }).isError, true);
  }
  await assert.rejects(ports.callTool(name, {}, { runtimeSessionId: null, runtimeSessionIdSource: null }),
    { code: "actions.input_invalid", kind: "invalid", text_key: "common.error.invalid" });
  caller = { ...context, permissions: [] };
  assert.deepEqual(await ports.tools, []);
  assert.equal(((await call({ input: "no access" }))!.result as { isError: boolean }).isError, true);
  caller = context;
  dispose();
  assert.deepEqual(await ports.tools, []);
});

test("MCP names are stable, distinguish normalized identities, and a custom alias two actions share lists neither without failing", async () => {
  const reference = { capability_id: "x".repeat(150) };
  assert.ok(actionMcpToolName(reference).length <= 128);
  assert.equal(actionMcpToolName(reference), actionMcpToolName({ ...reference }));
  assert.notEqual(actionMcpToolName({ capability_id: "test:a" }), actionMcpToolName({ capability_id: "test_a" }));
  const service = new ActionService();
  const second = { ...definition, capability_id: "test:second" };
  service.registerProvider({ provider: { provider_id: "words", title: "Words", kind: "system" }, definitions: [definition, second],
    handlers: [definition, second].map(d => ({ ...d, handle: () => [] })) });
  const ports = createActionMcpPorts({ service, context: () => context, serverInfo: { name: "actions", version: "1" }, toolName: () => "collision" });
  // W1-f: listing never fails on a collision; a name the naming function gives to two actions, even with their provider, goes to neither.
  assert.deepEqual(await ports.tools, []);
});

test("the public action tool name is molis_work_v1_action_<action>, with the long-name rule of every MCP tool name", () => {
  // The example in docs/mcp.md.
  assert.equal(molisWorkActionToolName({ capability_id: "goals.list" }), "molis_work_v1_action_goals.list");
  assert.equal(MOLIS_WORK_ACTION_TOOL_PREFIX, "molis_work_v1_action_");
  // The prefix is part of the identity that is normalized and capped, so a long action id still gives a legal, stable, distinct name.
  const long = { capability_id: "x".repeat(150) };
  assert.ok(molisWorkActionToolName(long).length <= 128);
  assert.match(molisWorkActionToolName(long), /^molis_work_v1_action_x+_[0-9a-f]{16}$/u);
  assert.equal(molisWorkActionToolName(long), molisWorkActionToolName({ ...long }));
  assert.notEqual(molisWorkActionToolName({ capability_id: "test:a" }), molisWorkActionToolName({ capability_id: "test_a" }));
  // The name that a client asks for is the one the generic rule gives to the prefixed id, and differs from the unprefixed tool name.
  const reference = { capability_id: "test:words" };
  assert.equal(molisWorkActionToolName(reference), actionMcpToolName({ ...reference, capability_id: "molis_work_v1_action_test:words" }));
  assert.notEqual(molisWorkActionToolName(reference), actionMcpToolName(reference));
});

test("W3-09-2-01: the public MCP adapter hides an unavailable granted action while a named call receives the owner's refusal", async () => {
  let ran = 0;
  const service = new ActionService();
  service.registerProvider({ provider: { provider_id: "words", title: "Words", kind: "system" }, definitions: [definition],
    handlers: [{ ...definition, availability: () => ({ available: false, code: "actions.plugin_disabled", reason: "Disabled by owner", text_key: "common.error.plugin-disabled" }), handle: () => { ran++; return []; } }] });
  const ports = createActionMcpPorts({ service, context: () => ({ ...context, allowed_actions: [{ capability_id: definition.capability_id, provider_id: "words" }] }), serverInfo: { name: "actions", version: "1" } });
  assert.deepEqual(await ports.tools, []);
  await assert.rejects(ports.callTool(actionMcpToolName(definition), { input: "原文" }, { runtimeSessionId: null, runtimeSessionIdSource: null }),
    error => error instanceof ActionError && error.code === "actions.plugin_disabled" && error.text_key === "common.error.plugin-disabled");
  assert.equal(ran, 0);
});

for (const internal of [false, true]) test(`W3-02-H-01 actual action MCP keeps the shared error body (${internal ? "internal" : "owner"})`, async () => {
  const service = new ActionService();
  const failure = internal ? new Error("forced failure") : new ActionError("catalog.reader_too_old", "future catalog", {
    text_key: "common.error.invalid", details: { current_version: 9, fields: ["revision"], recovery: "refresh", code: "forged.code", call_id: "forged-id" },
  });
  service.registerProvider({ provider: { provider_id: "words", title: "Words", kind: "system" }, definitions: [definition],
    handlers: [{ ...definition, handle: () => { throw failure; } }] });
  const ports = createActionMcpPorts({ service, context: () => context, serverInfo: { name: "actions", version: "1" } });
  const name = (await ports.tools)[0]!.name;
  const reply = await inAssistantPage("ja", () => handleMcpMessage({ id: 7, method: "tools/call", params: { name, arguments: { input: "read" },
    _meta: { "molis-work/callId": "forged-id" } } }, ports));
  const result = reply!.result as { isError: boolean; content: Array<{ text: string }> };
  assert.equal(result.isError, true);
  const body = JSON.parse(result.content[0]!.text);
  const ja = pageText("ja");
  assert.deepEqual(body, internal ? { error: ja("common.error.internal"), code: "actions.execution_failed", text_key: "common.error.internal" }
    : { error: ja("common.error.invalid"), code: "catalog.reader_too_old", text_key: "common.error.invalid", details: { current_version: 9, fields: ["revision"], recovery: "refresh" } });
});

test("createActionMcpPorts with known uses O(1) discoverOne on standard names, reports provider ambiguity, and gives a custom alias two actions share to neither", async () => {
  const service = new ActionService();
  let unrelatedAvailability = 0;
  const unrelated: ActionDefinition = { ...definition, capability_id: "test:unrelated" };
  service.registerProvider({ provider: { provider_id: "words", title: "Words", kind: "system" }, definitions: [definition, unrelated],
    handlers: [
      { ...definition, handle: (_caller, text) => (text as string).split(" ") },
      { ...unrelated, availability: () => { unrelatedAvailability++; return { available: true }; }, handle: () => [] },
    ] });
  let discoverCalls = 0, discoverOneCalls = 0;
  let caller = context;
  const wrapped: ActionClient = {
    discover: c => { discoverCalls++; return service.discover(c); },
    discoverOne: (c, ref) => { discoverOneCalls++; return service.discoverOne(c, ref); },
    invoke: (c, ref, input) => service.invoke(c, ref, input),
  };
  const name = molisWorkActionToolName(definition);
  const ports = createActionMcpPorts({
    service: wrapped,
    context: () => caller,
    serverInfo: { name: "actions", version: "1" },
    toolName: molisWorkActionToolName,
    known: wanted => wanted === name ? { capability_id: definition.capability_id, provider_id: "words" } : undefined,
  });
  const ok = await ports.callTool(name, { input: "one two" }, { runtimeSessionId: null, runtimeSessionIdSource: null });
  assert.ok(typeof ok !== "string");
  assert.deepEqual(ok.structuredContent, { result: ["one", "two"] });
  assert.equal(discoverOneCalls, 1, "standard injective name resolves via O(1) discoverOne");
  assert.equal(discoverCalls, 0, "standard injective name avoids full discover");
  assert.equal(unrelatedAvailability, 0, "unrelated actions are never evaluated");

  caller = { ...context, permissions: [] };
  await assert.rejects(ports.callTool(name, { input: "revoked" }, { runtimeSessionId: null, runtimeSessionIdSource: null }),
    { code: "actions.mcp_unavailable", kind: "unavailable", text_key: "workbench.mcp-access.error.action-gone" });
  assert.equal(discoverCalls, 0, "revoked target fails closed without falling back to full discover");
  caller = context;

  const ambiguousService: ActionClient = {
    discover: () => assert.fail("ambiguous discoverOne must not fall back to discover"),
    discoverOne: () => { throw new ActionError("actions.provider_ambiguous", "ambiguous provider", { text_key: "" }); },
    invoke: () => assert.fail("ambiguous target must not invoke"),
  };
  const ambiguousPorts = createActionMcpPorts({
    service: ambiguousService,
    context: () => caller,
    serverInfo: { name: "actions", version: "1" },
    toolName: molisWorkActionToolName,
    known: wanted => wanted === name ? { capability_id: definition.capability_id, provider_id: "words" } : undefined,
  });
  await assert.rejects(ambiguousPorts.callTool(name, { input: "conflict" }, { runtimeSessionId: null, runtimeSessionIdSource: null }), { code: "actions.provider_ambiguous" });

  const customAliasPorts = createActionMcpPorts({
    service: wrapped,
    context: () => caller,
    serverInfo: { name: "actions", version: "1" },
    toolName: () => "collision",
    known: wanted => wanted === "collision" ? { capability_id: definition.capability_id, provider_id: "words" } : undefined,
  });
  // A naming function that names both actions (and their provider-qualified names) alike can tell them apart by no name: neither gets it.
  await assert.rejects(customAliasPorts.callTool("collision", { input: "conflict" }, { runtimeSessionId: null, runtimeSessionIdSource: null }),
    { code: "actions.mcp_unavailable", kind: "unavailable", text_key: "workbench.mcp-access.error.action-gone" });
  assert.equal(discoverCalls, 1, "custom non-injective toolName still checks the full catalog for collisions");
  assert.deepEqual(await customAliasPorts.tools, [], "listing still succeeds");
});

// Two plugins (a platform identity cannot be shared, see action-service.test.ts W1-f reservation).
test("W1-f: two providers' same-named actions list as two tools named with their provider; other tools keep their names and tools/list succeeds", async () => {
  const service = new ActionService();
  const other: ActionDefinition = { ...definition, capability_id: "test:other" };
  const ran: string[] = [];
  for (const [provider_id, title] of [["words-b", "Words B"], ["words-a", "Words A"]] as const) {
    service.registerProvider({ provider: { provider_id, title, kind: "plugin" }, definitions: provider_id === "words-a" ? [definition, other] : [definition],
      handlers: [{ ...definition, handle: () => { ran.push(provider_id); return [provider_id]; } },
        ...(provider_id === "words-a" ? [{ ...other, handle: () => ["other"] }] : [])] });
  }
  const ports = createActionMcpPorts({ service, context: () => ({ ...context, locale: "en" }), serverInfo: { name: "actions", version: "1" }, toolName: molisWorkActionToolName });
  const listed = await handleMcpMessage({ id: 1, method: "tools/list", params: {} }, ports);
  const tools = (listed!.result as { tools: Array<{ name: string; description: string }> }).tools;
  const qualified = (provider: string) => molisWorkActionToolName({ capability_id: `${provider}.${definition.capability_id}` });
  assert.deepEqual(tools.map(tool => tool.name).sort(), [qualified("words-a"), qualified("words-b"), molisWorkActionToolName(other)].sort());
  assert.ok(!tools.some(tool => tool.name === molisWorkActionToolName(definition)), "the shared plain name goes to neither provider");
  assert.match(tools.find(tool => tool.name === qualified("words-b"))!.description, /Provider: words-b$/);
  assert.equal(tools.find(tool => tool.name === molisWorkActionToolName(other))!.description, other.action!.description, "a name nobody shares is unchanged");
  for (const locale of ["zh", "ja"]) {
    const otherLocale = createActionMcpPorts({ service, context: () => ({ ...context, locale }), serverInfo: { name: "actions", version: "1" }, toolName: molisWorkActionToolName });
    const page = await handleMcpMessage({ id: 2, method: "tools/list", params: {} }, otherLocale);
    assert.deepEqual((page!.result as { tools: unknown[] }).tools, tools);
  }
  for (const provider of ["words-a", "words-b"]) {
    const result = await ports.callTool(qualified(provider), { input: "x" }, { runtimeSessionId: null, runtimeSessionIdSource: null });
    assert.ok(typeof result !== "string");
    assert.deepEqual(result.structuredContent, { result: [provider] });
  }
  assert.deepEqual(ran, ["words-a", "words-b"], "each qualified name calls its own provider");
});

test("MCP strips only display labels, including nested and wrapped schemas, and validates against the original contract", async () => {
  const service = new ActionService();
  const input = { type: "object", title: "資料", properties: {
    title: { type: "string", title: "件名", description: "Enter the document heading.", enum: ["原文"] },
    fields: { type: "array", items: { oneOf: [{ type: "string", title: "テキスト" }, { type: "boolean", title: "可否" }] } },
  }, required: ["title"], examples: [{ title: "原文" }] };
  const output = { type: "array", title: "項目", items: { type: "object", properties: { title: { type: "string", title: "見出し" } } } };
  const read = { ...definition, action: { ...definition.action!, description: "Read the document by title.",
    input_schema: input, output_schema: output } };
  const calls: unknown[] = [];
  service.registerProvider({ provider: { provider_id: "documents", title: "文書", kind: "system" }, definitions: [read],
    handlers: [{ ...read, handle: (_caller, value) => { calls.push(value); return [value]; } }] });
  const ports = createActionMcpPorts({ service, context: () => context, serverInfo: { name: "docs", version: "1" } });
  const [tool] = await ports.tools;
  assert.deepEqual(tool!.inputSchema, { type: "object", properties: {
    title: { type: "string", description: "Enter the document heading.", enum: ["原文"] },
    fields: { type: "array", items: { oneOf: [{ type: "string" }, { type: "boolean" }] } },
  }, required: ["title"], examples: [{ title: "原文" }] });
  const wrapped = (tool!.outputSchema!.properties as Record<string, Omit<typeof output, "title">>).result!;
  assert.equal(wrapped.type, "array");
  assert.ok(!("title" in wrapped));
  assert.deepEqual(wrapped.items, { type: "object", properties: { title: { type: "string" } } });
  assert.equal(input.properties.title.title, "件名");
  assert.equal(output.items.properties.title.title, "見出し");
  const request = (args: Record<string, unknown>) => handleMcpMessage({ id: 1, method: "tools/call", params: { name: tool!.name, arguments: args } }, ports);
  const invalid = await request({ title: "unexpected" });
  assert.ok(invalid?.error || (invalid?.result as { isError?: boolean })?.isError);
  assert.equal(calls.length, 0);
  await request({ title: "原文" });
  assert.deepEqual(calls, [{ title: "原文" }]);
});
