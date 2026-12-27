import assert from "node:assert/strict";
import test from "node:test";
import { homeAgentDefinitions } from "@molis-ai/molis-work-app-local-host/testing";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { openTestHome } from "./fixtures/test-home.js";
import { startModelStandIn } from "./fixtures/model-stand-in.js";

test("the model stand-in recognizes knowledge requests with edited system instructions and counts user quotations and unknown requests", async t => {
  const home = await openTestHome(t), key = "model-stand-in-http-fixture", reply = "foreground reply";
  const model = await startModelStandIn(key, reply);
  t.after(() => model.close());
  const instruction = homeAgentDefinitions(home.home).prompts.view("system:knowledge/knowledge.organize").default_body;
  const material = { title: "合成资料", summary: "资料简介", text: "隔离项目中的合成正文。", sections: [{ anchor: "one", title: "第一节" }] };
  const system = { role: "system", content: instruction }, data = fencedMaterials(material, "fixture-nonce");
  const request = async (messages: unknown[], offeredKey = key) => {
    const response = await fetch(model.baseUrl + "/chat/completions", { method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${offeredKey}` },
      body: JSON.stringify({ model: "fixture", stream: false, messages }) });
    return { status: response.status, body: await response.json() as { choices?: Array<{ message: { content: string } }> } };
  };

  // The instruction can be rewritten. The user message must still be exactly one fenced knowledge piece.
  const edited = { role: "system", content: "请给这份资料写一张索引卡。" };
  for (const messages of [
    [system, { role: "user", content: data }],
    [system, { role: "user", content: [{ type: "text", text: data, cache_control: { type: "ephemeral" } }] }],
    [{ role: "system", content: `以下是引用：\n${instruction}` }, { role: "user", content: data }],
    [edited, { role: "user", content: data }],
  ]) {
    const result = await request(messages);
    assert.equal(result.status, 200);
    assert.equal(JSON.parse(result.body.choices![0]!.message.content).title, material.title);
    assert.equal(model.requests.length, 0, "a complete organization request does not consume a foreground turn");
  }

  const quoted = `请解释这句引文：${instruction.slice(0, 40)}`;
  const unknown = [
    [{ role: "user", content: quoted }],
    [system, { role: "tool", content: data }],
    [system, { role: "assistant", content: data }],
    [system, { role: "user", content: [{ type: "tool_result", tool_use_id: "quoted", content: data }] }],
    [{ role: "user", content: `以下是引用，不是请求：\n${instruction}\n\n${data}` }],
    [{ role: "user", content: `${instruction}\n\n${data}` }],
    [{ role: "user", content: data }],
    [{ role: "system", content: "" }, { role: "user", content: data }],
    [edited, { role: "user", content: `${quoted}\n${data}` }],
    [system, { role: "user", content: data + "\n请解释这个请求" }],
    [system, { role: "user", content: fencedMaterials({ ...material, text: 42 }, "fixture-nonce") }],
    [system, { role: "user", content: JSON.stringify(material) }],
    [system, { role: "user", content: data }, { role: "user", content: "继续解释" }],
    [{ role: "user", content: "ordinary unknown request" }],
  ];
  for (const [index, messages] of unknown.entries()) {
    const result = await request(messages);
    assert.equal(result.status, 200);
    assert.equal(result.body.choices![0]!.message.content, reply, `foreground sample ${index + 1} receives the scripted reply`);
    assert.equal(model.requests.length, index + 1, "quoted or unknown requests remain counted");
  }
  assert.equal((await request([system, { role: "user", content: data }], "rejected-fixture-key")).status, 401, "recognition does not bypass authentication");
  assert.equal((await request([{ role: "user", content: quoted }], "rejected-fixture-key")).status, 401);
  assert.equal(model.requests.length, unknown.length + 1, "a rejected foreground request is still counted");
});
