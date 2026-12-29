import { pageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import test from "node:test";
import { homeHostUrl } from "@molis-ai/molis-work-app-local-host";
import { RuntimeProjectConnection } from "@molis-ai/molis-work-app-local-host/testing";
import { createActionMcpPorts, createMcpContextPresenter, handleMcpMessage } from "@molis-ai/molis-work-app-mcp";
import { ActionError, type ActionCallContext, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { actionErrorFromResponse } from "@molis-ai/molis-work-plugin-sdk";
import { UI_TEXT_UNAVAILABLE } from "@molis-ai/molis-work-plugin-sdk/ui";
import { handleLocalMcpRequest, mcpFailureWords } from "../apps/local-host/dist/mcp-request-lifetime.js";

// S2A-P1-07 / S3-5-P1-05 (decision 97): what an MCP client reads for a failure is the dictionary sentence in the Home's language, never the
// developer's English message and never a bare key. This process installs no UI text, as the stdio MCP process did before it started to.

type Body = { error: string; code: string; text_key?: string; call_id?: string };

/** One failing `tools/call` through the Host's MCP door, read in `locale`. */
async function failedCall(failure: unknown, locale: "zh" | "en" | "ja"): Promise<Body> {
  const reply = await handleLocalMcpRequest({ id: 1, method: "tools/call", params: { name: "fixture_tool", arguments: {} } }, undefined, {
    tools: async () => ({ tools: [] }),
    callTool: async () => { throw failure; },
    words: error => mcpFailureWords(error, locale),
  }) as { result: { isError: boolean; content: Array<{ text: string }> } };
  assert.equal(reply.result.isError, true);
  return JSON.parse(reply.result.content[0]!.text) as Body;
}

test("the Host's MCP door answers an uncoded failure, a keyless refusal and an unknown key in the Home's words, never the message", async () => {
  const cases: Array<{ failure: unknown; code: string; key: string; secret: string }> = [
    { failure: new Error("ENOENT /Users/someone/private/path"), code: "actions.execution_failed", key: "common.error.internal", secret: "ENOENT" },
    { failure: new ActionError("fixture.broken", "Fixture developer message", { text_key: "" }), code: "fixture.broken", key: "common.error.invalid", secret: "Fixture developer message" },
    { failure: new ActionError("fixture.denied", "Denied by the owner's check", { kind: "forbidden", text_key: "" }), code: "fixture.denied", key: "common.error.forbidden", secret: "Denied by the owner" },
    { failure: new ActionError("fixture.broken", "Unknown key developer message", { text_key: "workbench.no-such-key-anywhere" }), code: "fixture.broken", key: "common.error.invalid", secret: "Unknown key developer message" },
  ];
  for (const { failure, code, key, secret } of cases) {
    const read = await Promise.all((["zh", "en", "ja"] as const).map(async locale => ({ locale, body: await failedCall(failure, locale) })));
    for (const { locale, body } of read) {
      assert.equal(body.code, code, `${code}: the code stays for developers`);
      assert.equal(body.error, pageText(locale)(key), `${code} in ${locale}: the shared sentence of its kind`);
      assert.ok(!JSON.stringify(body).includes(secret), `${code} in ${locale}: the developer's message never reaches the client`);
      assert.ok(!/^[a-z]+(\.[a-z0-9-]+)+$/u.test(body.error), `${code} in ${locale}: never a bare key (${body.error})`);
    }
    assert.equal(new Set(read.map(entry => entry.body.error)).size, 3, `${code}: the words follow the Home's language`);
  }
});

test("a refusal the resident Host already worded in its owner's dictionary keeps those words; a key the Host knows reads in the Home's language", async () => {
  // A plugin's own key that this process cannot read: the answering Host's words pass on as they came.
  const forwarded = actionErrorFromResponse(400, { error: "插件自己的话", code: "fixture.refused", text_key: "fixture.error.refused" });
  assert.equal((await failedCall(forwarded, "zh")).error, "插件自己的话");
  // A platform key reads again in the reader's language.
  const keyed = new ActionError("actions.forbidden", "Developer detail", { text_key: "common.error.forbidden" });
  assert.equal((await failedCall(keyed, "ja")).error, pageText("ja")("common.error.forbidden"));
});

test("an embedded action MCP with no language says no key and no message for a keyless refusal", async () => {
  const definition: ActionDefinition = { capability_id: "test:refuse", operation: "query",
    action: { title: "Refuse", description: "Always refuses", kind: "query", effect: "read", scope: "project", audiences: ["mcp"],
      permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } } };
  const service = new ActionService();
  service.registerProvider({ provider: { provider_id: "refuser", title: "Refuser", kind: "system" }, definitions: [definition],
    handlers: [{ ...definition, handle: () => { throw new ActionError("fixture.denied", "Denied by the owner's check", { kind: "forbidden", text_key: "" }); } }] });
  const caller: ActionCallContext = { actor_id: "client", project_id: "p", audience: "mcp", principal: { kind: "mcp_client", client_id: "client" }, permissions: [] };
  const ports = createActionMcpPorts({ service, context: () => caller, serverInfo: { name: "refuser", version: "1" } });
  const name = (await ports.tools)[0]!.name;
  const reply = await handleMcpMessage({ id: 2, method: "tools/call", params: { name, arguments: {} } }, ports) as { result: { isError: boolean; content: Array<{ text: string }> } };
  assert.equal(reply.result.isError, true);
  const body = JSON.parse(reply.result.content[0]!.text) as Body;
  assert.equal(body.code, "fixture.denied");
  assert.equal(body.error, UI_TEXT_UNAVAILABLE, "without a language there is no sentence to say: neither `common.error.forbidden` nor the message");
});

test("optional context a client cannot read says why in the words the Host supplies, and never a bare key without them", async () => {
  const host = { homeDirectory: "/test-home", runtimeContext: { runtime_id: "fixture", stable_work_context_id: "session", host_declares_stable: true } };
  const refusal = () => { throw new ActionError("actions.forbidden", "Private guidance diagnostic", { kind: "forbidden", text_key: "" }); };
  const present = (words?: (error: unknown) => string) => createMcpContextPresenter({ homeHostUrl, connection: new RuntimeProjectConnection(),
    createError: (code, message) => new ActionError(code, message, { text_key: "common.error.invalid" }),
    readGuidance: async () => refusal(), readResumeSections: async () => refusal(), ...(words ? { words } : {}) });
  const resolution = { connection: { project_id: "first", database_path: "/first.db" } } as never;
  const worded = JSON.parse(await present(error => mcpFailureWords(error, "zh"))(resolution, host));
  assert.deepEqual(worded.project_guidance_error, { code: "actions.forbidden", message: pageText("zh")("common.error.forbidden") });
  assert.deepEqual(worded.resume_error, { code: "actions.forbidden", message: pageText("zh")("common.error.forbidden") });
  const bare = JSON.parse(await present()(resolution, host));
  assert.deepEqual(bare.project_guidance_error, { code: "actions.forbidden", message: UI_TEXT_UNAVAILABLE });
});
