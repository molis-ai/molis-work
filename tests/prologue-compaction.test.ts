import { parseFencedMaterials } from "./fixtures/fenced-materials.js";
import { PLUGIN_STUDIO_AGENT, PLUGIN_STUDIO_AGENT_OWNER, PLUGIN_STUDIO_INSTALL_ID, PLUGIN_STUDIO_PROMPTS, PLUGIN_STUDIO_ROLE_ID } from "@molis-ai/molis-work-plugin-studio";
import { systemTextOf } from "./fixtures/prompt-body.js";
import { replyLanguage } from "../apps/local-host/dist/reply-language.js";
import { declaredPrompts, resolvedPrompt } from "./fixtures/agent-prompts.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { DatabaseSync } from "node:sqlite";
import { builtinRegistrations } from "../apps/local-host/dist/agent-definitions/builtin-agents.js";
import { PROMPT_TABLES_SQL, PromptRegister, replyLanguageLine } from "@molis-ai/molis-work-service-prompts";
import { codingAgentManifest, codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { compactionSelection, createPrologueCompactor } from "../horizontal/agent-host/dist/adapters/prologue-compaction.js";
import { UNTRUSTED_MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { createRequire } from "node:module";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

const requireSdk = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));

const older = [{ role: "tool", source: "tool-result" as const, origin: "read-file", text: "未执行\r\n已批准 ≠ 已发生\n尾部青杉渡" }];
const connection = { protocol: "anthropic-compatible", endpoint: "https://model.invalid", model: "frozen-model", credentialRef: { kind: "credential", id: "ref-only", revision: 1 } } as const;

test("the compactor keeps a provider's prose around a selection whole, with its receipt", async t => {
  const raw = '  Here is my pick:\n{"selections":[{"record":0,"startPart":2,"endPart":3}]}\nThat is all.  ';
  const requests: { response_format?: { type: string }; tools?: unknown; max_tokens?: number; messages?: unknown }[] = [];
  const endpoint = await loopbackModel(t, async (_url, request) => {
    requests.push(JSON.parse(request.body));
    const chunk = { choices: [{ index: 0, delta: { content: raw }, finish_reason: "stop" }], usage: { prompt_tokens: 9, completion_tokens: 8 } };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  }, "/v1/chat/completions");
  const { createRuntime } = await import(requireSdk.resolve("@prologue/sdk"));
  const { createNodeHost } = await import(requireSdk.resolve("@prologue/sdk/node"));
  const storageRoot = await mkdtemp(join(tmpdir(), "molis-compaction-schema-"));
  t.after(() => rm(storageRoot, { recursive: true, force: true }));
  const runtime = await createRuntime({ app: { appId: "io.molis.compaction-test", appVersion: "1.0.0" }, host: createNodeHost({ storageRoot }),
    preset: "local-agent", network: { model: true, loopback: true } });
  try {
    const compact = createPrologueCompactor({ runtime, connection: { protocol: "openai-compatible", endpoint, model: "fixture" }, prompt: "Select excerpts." });
    const receipts: string[] = [];
    const summary = await compact({ older, reportUsage: async ({ callId }) => { receipts.push(callId); } });
    assert.ok(typeof summary === "string" && summary.endsWith(raw));
    assert.equal(receipts.length, 1);
    assert.deepEqual(requests.map(request => [request.response_format?.type, request.tools]), [[undefined, undefined]],
      "no protocol's own structured-output field is sent (decision 99)");
    assert.ok(JSON.stringify(requests[0]!.messages).includes("response_schema"), "the schema is told in the instructions instead");
    assert.equal("max_tokens" in requests[0]!, false, "compaction without explicit maxOutputTokens omits max_tokens instead of forcing 60,000");
    const bounded = createPrologueCompactor({ runtime, connection: { protocol: "openai-compatible", endpoint, model: "fixture" }, prompt: "Select excerpts.", maxOutputTokens: 12_345 });
    await bounded({ older });
    assert.equal(requests[1]?.max_tokens, 12_345, "compaction forwards explicit maxOutputTokens when configured");
  } finally { await runtime.shutdown(); }
});

test("packed SDK avoids repeated compaction of protected prompts across real Node reads and restart", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-compaction-growth-"));
  await writeFile(join(root, "sample.txt"), "Original file evidence.\n");
  let requests = 0, reads = 0, compactions = 0;
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    requests++;
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
    const compact = JSON.stringify(body.system).includes("SELECT_ONLY");
    if (compact) compactions++;
    else reads++;
    const tool = !compact && reads <= 6;
    const events: string[] = [];
    const emit = (type: string, value: unknown) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value as object })}\n\n`);
    emit("message_start", { message: { id: "growth-test", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 20, output_tokens: 0 } } });
    if (tool) emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: `read-${reads}`, name: "read", input: { path: "sample.txt" } } });
    else {
      emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: compact ? '{"selections":[]}' : "Read evidence retained." } });
    }
    emit("content_block_stop", { index: 0 });
    emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } });
    emit("message_stop", {});
    return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
  });
  const make = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.compaction-test", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only" });
  let adapter = await make();
  try {
    const directory = { canonical_path: root, realpath_verified: true };
    const session = await adapter.createSession({ title: "Growth", project_id: "test", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "test", actor_id: "test", directory });
    const handle = await adapter.start({ project_id: "test", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "test", actor_id: "test", session, directory, role_id: "reader", task: "Read sample.txt six times, preserve all observations, then finish.",
      role: { role_id: "reader", execution: "read-only", host_tools: ["read-file"],
        compaction: { above_tokens: 1000, prompt: resolvedPrompt("compact", "SELECT_ONLY: select original excerpts.", { layer: "base" }) },
        prompts: [resolvedPrompt("base", "Preserve this role instruction. ".repeat(500), { layer: "base" })] } });
    const deadline = Date.now() + 20_000;
    let view = await adapter.read(handle.ref);
    while (!["completed", "failed", "stopped", "cancelled"].includes(view.phase)) {
      if (Date.now() > deadline) throw new Error("Run did not finish");
      await new Promise(resolve => setTimeout(resolve, 10));
      view = await adapter.read(handle.ref);
    }
    assert.equal(view.phase, "completed", JSON.stringify(view));
    assert.equal(view.activity.filter(item => item.name === "read" && item.state === "completed").length, 6);
    assert.equal(compactions, 1);
    assert.equal(await readFile(join(root, "sample.txt"), "utf8"), "Original file evidence.\n");
    const count = requests;
    await adapter.close(); adapter = await make();
    assert.deepEqual(await adapter.read(handle.ref), view);
    assert.equal(requests, count, "restart reads the original result without model or tool replay");
  } finally { await adapter.close(); await rm(root, { recursive: true, force: true }); }
});

function fixture(events: unknown[] = []) {
  let listener: ((event: any) => void) | undefined;
  let input: any, creates = 0, cancels = 0, unsubscribes = 0;
  let release: (() => void) | undefined;
  const run = { cancel: async () => { cancels++; listener?.({ type: "cancelled" }); },
    subscribe: (fn: (event: any) => void) => { listener = fn; events.forEach(fn); return () => { unsubscribes++; listener = undefined; }; } };
  const runtime = { sessions: { create: async (options: unknown) => { creates++; assert.deepEqual(options, { ephemeral: true });
    return { startRun: async (request: unknown) => { input = request; if (release) await new Promise<void>(resolve => { release = resolve; }); return run; } }; } } };
  return { compact: createPrologueCompactor({ runtime: runtime as never, connection, prompt: "仅选原文" }),
    emit: (event: unknown) => listener?.(event), input: () => input, counts: () => ({ creates, cancels, unsubscribes }),
    pauseStart() { release = () => {}; }, releaseStart() { release?.(); } };
}

test("compaction copies original Unicode and line endings, keeps every pick that names real parts and refuses only an answer with none", () => {
  const first = { record: 0, startPart: 1, endPart: 1 };
  const kept = { excerpts: [{ record: 0, text: "未执行\r\n" }] };
  assert.deepEqual(compactionSelection({ selections: [{ ...first, endPart: 2 }] }, older), { excerpts: [{ record: 0, text: "未执行\r\n已批准 ≠ 已发生\n" }] });
  assert.deepEqual(compactionSelection({ selections: [] }, older), { excerpts: [] });
  assert.deepEqual(compactionSelection({ selections: [{ ...first, record: 1 }, first] }, [...older, { role: "assistant", text: "" }]), kept);
  assert.deepEqual(compactionSelection({ selections: [{ record: 0, startPart: 2, endPart: 9 }] }, older), { excerpts: [{ record: 0, text: "已批准 ≠ 已发生\n尾部青杉渡" }] });
  assert.deepEqual(compactionSelection({ selections: [{ ...first, record: 7 }, first] }, older), kept);
  for (const pick of [{ ...first, startPart: 0 }, { ...first, record: 1 }, { ...first, startPart: 4, endPart: 4 }]) {
    assert.throws(() => compactionSelection({ selections: [pick] }, older), { code: "CONTEXT_COMPACTION_INVALID" });
  }
});

test("summary uses the frozen model without tools, retains data provenance and cleans synchronous replay listeners", async () => {
  const f = fixture([{ type: "text-delta", text: '{"selections":[{"record":0,"startPart":2,"endPart":3}]}' }, { type: "completed" }]);
  assert.deepEqual(await f.compact({ older, instructions: ["不要重跑副作用"], retained: [{ role: "user", text: "保留决定" }] }), { excerpts: [{ record: 0, text: "已批准 ≠ 已发生\n尾部青杉渡" }] });
  assert.equal(f.input().params.structured.mode, "local", "a protocol's own structured-output field is never asked for (decision 99)");
  assert.equal(f.input().model, "frozen-model"); assert.equal(f.input().tools, undefined);
  assert.equal(f.input().params.maxOutputTokens, undefined, "default compaction leaves maxOutputTokens unset so the provider/protocol default applies");
  const { messages, params } = f.input();
  assert.deepEqual(JSON.parse(messages.filter((message: { role: string }) => message.role === "system").at(-1).text).response_schema, params.structured.schema);
  const supplied = parseFencedMaterials<{ instructions: string[]; retained: unknown[]; older: { source: string; parts: { text: string }[] }[] }>(messages.at(-1).text);
  assert.deepEqual(supplied.retained, [{ role: "user", text: "保留决定" }]);
  assert.equal(messages.at(-1).role, "user");
  assert.equal(supplied.older[0]!.source, "tool-result"); assert.equal(supplied.older[0]!.parts[0]!.text, "未执行\r\n");
  assert.deepEqual(supplied.instructions, ["不要重跑副作用"]);
  assert.deepEqual(f.counts(), { creates: 1, cancels: 0, unsubscribes: 1 });
});

test("compactor forwards model-window maxOutputTokens passed from prologue-run", async () => {
  let seen: any;
  const runtime = { sessions: { create: async () => ({ startRun: async (request: unknown) => {
    seen = request;
    return { cancel: async () => {}, subscribe: (fn: (event: any) => void) => {
      fn({ type: "text-delta", text: '{"selections":[]}' }); fn({ type: "completed" }); return () => {};
    } };
  } }) } };
  const compact = createPrologueCompactor({ runtime: runtime as never, connection: { ...connection, protocol: "openai-compatible" }, prompt: "仅选原文", maxOutputTokens: 32_768 });
  assert.deepEqual(await compact({ older }), { excerpts: [] });
  assert.equal(seen.params.maxOutputTokens, 32_768);
  assert.equal(seen.params.structured.mode, "local", "no protocol's own structured-output field is asked for (decision 99)");
  assert.equal(seen.tools, undefined);
});

test("parent stop cancels an in-flight selection once, never commits late output", async () => {
  const f = fixture(), abort = new AbortController();
  const pending = f.compact({ older, signal: abort.signal });
  await new Promise(resolve => setImmediate(resolve));
  abort.abort(); f.emit({ type: "text-delta", text: '{"selections":[]}' }); f.emit({ type: "completed" });
  await assert.rejects(pending, { code: "CANCELLED", text_key: "workbench.assistant-stop.compaction-cancelled" });
  assert.deepEqual(f.counts(), { creates: 1, cancels: 1, unsubscribes: 1 });
  await assert.rejects(f.compact({ older, signal: abort.signal }), { code: "CANCELLED", text_key: "workbench.assistant-stop.compaction-cancelled" });
  assert.equal(f.counts().creates, 1);
});

test("stop during SDK start is a cancel and keeps nothing; a tool call, an empty or unfinished answer fail closed", async () => {
  const f = fixture(), abort = new AbortController(); f.pauseStart();
  const pending = f.compact({ older, signal: abort.signal });
  await new Promise(resolve => setImmediate(resolve)); abort.abort(); f.releaseStart();
  // C-09: a cancel is reported as a cancel, not as a bad answer.
  await assert.rejects(pending, { code: "CANCELLED", text_key: "workbench.assistant-stop.compaction-cancelled" });
  assert.equal(f.counts().cancels, 1);
  for (const events of [
    [{ type: "tool-call", call: { name: "write" } }],
    [{ type: "completed" }], [{ type: "failed", error: { code: "MODEL_NETWORK_FAILED" } }],
    [{ type: "text-delta", text: '{"selections":[{"record":0,"startPart":1,"endPart":1}]}' }, { type: "failed", error: { code: "MODEL_NETWORK_FAILED" } }],
  ]) await assert.rejects(fixture(events).compact({ older }), (error: { code?: string }) => error.code === "CONTEXT_COMPACTION_INVALID");
});

test("decision 70: an answer that came back is kept, however long or out of format, and costs no second call", async () => {
  const pick = { record: 0, startPart: 3, endPart: 3 };
  for (const text of ["前面在读文件，决定不改代码。", '{"selections":[{"record":0,"st',
    JSON.stringify({ selections: [pick, { record: 0, part: 1 }] }),
    `  说明\n${JSON.stringify({ selections: [pick] })}\r\n另外一句。  `]) {
    const f = fixture([{ type: "text-delta", text }, { type: "completed" }]);
    const summary = await f.compact({ older });
    assert.ok(typeof summary === "string" && summary.endsWith(text));
    assert.deepEqual(f.counts(), { creates: 1, cancels: 0, unsubscribes: 1 });
  }
  // A long answer is kept whole: there is no fixed summary size to cut it to (decision 98); the SDK checks the snapshot against the real window.
  const long = fixture([{ type: "text-delta", text: "长".repeat(30_000) }, { type: "completed", stopReason: "max-tokens" }]);
  const fitted = await long.compact({ older }) as string;
  assert.ok(fitted.endsWith("长".repeat(30_000)));
  assert.deepEqual(long.counts(), { creates: 1, cancels: 0, unsubscribes: 1 });
});


test("replayed JSON tool output has exact selectable parts instead of a single oversized line", async () => {
  const original = `[historical tool-result run:old]\n` + JSON.stringify({ text: "关键决定：不要修改\n" + "例子🌲".repeat(2000) + "\n尾部证据：仍未执行" });
  const f = fixture([{ type: "text-delta", text: '{"selections":[]}' }, { type: "completed" }]);
  await f.compact({ older: [{ role: "user", source: "tool-result", text: original }] });
  const row = parseFencedMaterials<{ older: { partCount: number; parts: { text: string }[] }[] }>(f.input().messages.at(-1).text).older[0]!;
  assert.ok(row.partCount > 4); assert.equal(row.parts.map(p => p.text).join(""), original);
  assert.ok(row.parts.every(p => [...p.text].length <= 1024));
  const last = compactionSelection({ selections: [{ record: 0, startPart: row.partCount, endPart: row.partCount }] }, [{ role: "user", text: original }]);
  assert.match(last.excerpts[0].text, /尾部证据/); assert.ok(original.includes(last.excerpts[0].text));
});

test("compaction awaits parent receipt persistence before returning; failed selection keeps prior charges", async () => {
  const receipt = { input: { source: 'reported', tokens: 13 }, output: { source: 'reported', tokens: 7 },
    cacheRead: { source: 'reported', tokens: 2 }, cacheWrite: { source: 'unknown', tokens: undefined }, cost: { source: 'unknown', amount: undefined, currency: undefined } };
  let release!: () => void, saved = false, resolved = false;
  const gate = new Promise<void>(r => { release = r; });
  const f = fixture([{ type: 'usage-recorded', callId: 'c1', receipt }, { type: 'text-delta', text: '{"selections":[]}' }, { type: 'completed' }]);
  const run = f.compact({ older, reportUsage: async event => { assert.equal(event.callId, 'c1'); assert.deepEqual(event.receipt, receipt); await gate; saved = true; } }).then(value => { resolved = true; return value; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(resolved, false); release();
  await run; assert.equal(saved, true);
  const invalid = fixture([{ type: 'usage-recorded', callId: 'failed', receipt }, { type: 'text-delta', text: '{"selections":[{"record":9,"startPart":1,"endPart":1}]}' }, { type: 'completed' }]);
  let captured = 0;
  await assert.rejects(invalid.compact({ older, reportUsage: async () => { captured++; } }), { code: "CONTEXT_COMPACTION_INVALID", text_key: "workbench.assistant-stop.compaction-failed" });
  const repair = parseFencedMaterials<{ error: unknown }>(invalid.input().messages.at(-1).text);
  assert.deepEqual(repair.error, { code: "invalid_range" });
  assert.equal(captured, 2, "one format repair retains both model receipts");
  const failed = fixture([{ type: 'usage-recorded', callId: 'c1', receipt }, { type: 'text-delta', text: '{"selections":[]}' }, { type: 'completed' }]);
  await assert.rejects(failed.compact({ older, reportUsage: async () => { throw new Error('ledger not saved'); } }), /ledger not saved/);
});


test("invalid complete selections receive exactly one repair without accepting invented excerpts", async () => {
  const inputs: any[] = [];
  const runtime = { sessions: { create: async () => ({ startRun: async (request: unknown) => {
    inputs.push(request);
    const text = inputs.length === 1 ? '{"selections":[{"record":0,"startPart":4,"endPart":4}]}' : '{"selections":[{"record":0,"startPart":1,"endPart":2}]}';
    return { cancel: async () => {}, subscribe: (listener: (event: any) => void) => {
      listener({type:"text-delta",text});listener({type:"completed"});return () => {};
    } };
  } }) } };
  const compact = createPrologueCompactor({ runtime: runtime as never, connection, prompt: "只选原文" });
  assert.deepEqual(await compact({older}), {excerpts:[{record:0,text:"未执行\r\n已批准 ≠ 已发生\n"}]});
  assert.equal(inputs.length,2);
  assert.deepEqual(inputs[1].messages.slice(0, -1), inputs[0].messages, "repair keeps the original instructions, schema and records");
  assert.equal(inputs[1].model,connection.model);
  assert.equal(inputs[1].tools,undefined);
  // How to answer a repair is the registered prompt's: the system text is the same on both attempts, nothing appended in code.
  assert.equal(inputs[1].messages[0].text.split("\n\n").at(-1), "只选原文");
  // The repair is facts under the fixed notice, fenced: what the check found and the previous output, as data (S-13).
  const [notice, begin, data, end] = inputs[1].messages.at(-1).text.split("\n");
  assert.equal(notice,UNTRUSTED_MATERIALS_NOTICE);
  assert.match(begin,/^BEGIN_MATERIALS_[0-9a-f-]{36}$/);
  assert.equal(end,begin.replace(/^BEGIN_/,"END_"));
  const repair = JSON.parse(data);
  assert.deepEqual(Object.keys(repair).sort(),["error","previous_output"]);
  assert.equal(repair.previous_output,'{"selections":[{"record":0,"startPart":4,"endPart":4}]}');
  assert.deepEqual(repair.error, { code: "start_out_of_range", record: 0, partCount: 3, startPart: 4, endPart: 4 });
});

test("stop while starting a repair cancels that request and cannot return late excerpts", async () => {
  let starts = 0, cancels = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const abort = new AbortController();
  const runtime = { sessions: { create: async () => ({ startRun: async () => {
    starts++;
    if (starts === 2) { abort.abort(); await gate; }
    return { cancel: async () => { cancels++; }, subscribe: (listener: (event: any) => void) => {
      listener({type:"text-delta",text:'{"selections":[{"record":0,"startPart":4,"endPart":4}]}'});
      listener({type:"completed"});return () => {};
    } };
  } }) } };
  const compact = createPrologueCompactor({ runtime: runtime as never, connection, prompt: "只选原文" });
  const pending = compact({older,signal:abort.signal});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts,2);release();
  await assert.rejects(pending,{ code: "CANCELLED", text_key: "workbench.assistant-stop.compaction-cancelled" });
  assert.equal(cancels,1,"the newly returned repair Run is cancelled");
});

test("Node file observations include the tail of ordinary source files beyond 200 lines", { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-source-tail-"));
  const sentinel = "TAIL_RULE_308_KEEP_NAVIGATION_CLICKABLE";
  await writeFile(join(root, "layout.ts"), Array.from({length:307},(_,i)=>`// source line ${i+1}`).join('\n')+'\n'+sentinel);
  let requests=0;
  const modelEndpoint = await loopbackModel(t,async (_url:unknown,init:RequestInit)=>{
    requests++;
    const raw=typeof init.body==='string'?init.body:new TextDecoder().decode(init.body as Uint8Array);
    if(requests===2)assert.ok(raw.includes(sentinel),"the actual follow-up model request must contain the tail");
    const events:string[]=[];
    const emit=(type:string,value:unknown)=>events.push(`event: ${type}\ndata: ${JSON.stringify({type,...value as object})}\n\n`);
    emit("message_start",{message:{id:"tail-test",type:"message",role:"assistant",model:"fixture",content:[],usage:{input_tokens:20,output_tokens:0}}});
    if(requests===1)emit("content_block_start",{index:0,content_block:{type:"tool_use",id:"read-tail",name:"read",input:{path:"layout.ts"}}});
    else {emit("content_block_start",{index:0,content_block:{type:"text",text:""}});emit("content_block_delta",{index:0,delta:{type:"text_delta",text:"Tail received."}});}
    emit("content_block_stop",{index:0});emit("message_delta",{delta:{stop_reason:requests===1?"tool_use":"end_turn"},usage:{output_tokens:8}});emit("message_stop",{});
    return new Response(events.join(''),{headers:{"content-type":"text/event-stream"}});
  });
  const adapter=await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,app:{appId:"io.molis.tail-test",appVersion:"1.0.0"},storageRoot:join(root,"runtime"),
    modelConfiguration:async()=>({protocol:"anthropic-compatible",endpoint:modelEndpoint,model:"fixture",credential_ref:"fixture"}),resolveCredential:()=>"test-only"});
  try {
    const directory={canonical_path:root,realpath_verified:true};
    const session=await adapter.createSession({title:"Read source tail",project_id:"test",plugin_id:"4195638c-0ef3-4d89-9f95-e97baad5e8c8",install_id:"test",actor_id:"test",directory});
    const handle=await adapter.start({project_id:"test",plugin_id:"4195638c-0ef3-4d89-9f95-e97baad5e8c8",install_id:"test",actor_id:"test",session,directory,role_id:"reader",task:"Read layout.ts then finish.",
      role:{role_id:"reader",execution:"read-only",host_tools:["read-file"],prompts:[]}});
    let view=await adapter.read(handle.ref);const deadline=Date.now()+20_000;
    while(!["completed","failed","stopped","cancelled"].includes(view.phase)){
      if(Date.now()>deadline)throw new Error("tail observation did not finish");
      await new Promise(resolve=>setTimeout(resolve,10));view=await adapter.read(handle.ref);
    }
    assert.equal(view.phase,"completed",JSON.stringify(view));assert.equal(requests,2);
  } finally {await adapter.close();await rm(root,{recursive:true,force:true});}
});

for (const scenario of ["invalid", "prose", "oversize", "studio"] as const)
test(`early compaction continues in the available window and records only the text actually sent (${scenario})`, { timeout: 60_000 }, async t => {
  const studio = scenario === "studio", response = studio ? "prose" : scenario;
  const plugin_id = studio ? PLUGIN_STUDIO_AGENT_OWNER : codingManifest.plugin_uuid;
  const manifest = studio ? PLUGIN_STUDIO_AGENT : codingAgentManifest, role_id = studio ? PLUGIN_STUDIO_ROLE_ID : "builder";
  const roleBase = manifest.roles.find(role => role.role_id === role_id)!.prompts![0]!;
  const language = replyLanguage("ja"), languageLine = replyLanguageLine(language.name);
  const sseResponse = (text: string, tool?: { name: string; input: unknown }) => {
    const events: string[] = [];
    const emit = (type: string, value: Record<string, unknown>) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
    emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
    // Older file results can be re-read and the SDK may shorten them before compaction.
    // Include the assistant's progress reports in the large-history case so a marked summary really saves space.
    let index = 0;
    if (!tool) {
      emit("content_block_start", { index, content_block: { type: "text", text: "" } });
      emit("content_block_delta", { index, delta: { type: "text_delta", text: tool ? "Observed output. ".repeat(1_200) : text } });
      emit("content_block_stop", { index });
      index++;
    }
    if (tool) {
      emit("content_block_start", { index, content_block: { type: "tool_use", id: `call-${calls}`, name: tool.name, input: tool.input } });
      emit("content_block_stop", { index });
    }
    emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } });
    emit("message_stop", {});
    return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
  };
  const bodyOf = (init: RequestInit) => JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array));
  const root = await mkdtemp(join(tmpdir(), "molis-compaction-continue-"));
  // A 64 KiB fallback is useful only if it is shorter than the prefix it would replace.
  const windowTokens = 64_000;
  const files = Array.from({ length: 6 }, (_, i) => `part-${i}.md`);
  for (const name of files) {
    await writeFile(join(root, name), Array.from({ length: 200 }, (_, i) => `${name} line ${i}: a habit check-in note that makes the context large enough.`).join("\n") + "\n");
  }
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(PROMPT_TABLES_SQL);
  const register = new PromptRegister(db, { words: (_owner, prompt) => ({ title: prompt.prompt_id, purpose: "", used_by: [] }) });
  for (const entry of builtinRegistrations()) register.register(entry);
  register.register({ owner_id: codingManifest.plugin_uuid, source: { kind: "plugin", plugin_id: codingManifest.plugin_uuid,
    title: codingManifest.name, state: "enabled" }, prompts: codingPrompts });
  const atSend: number[] = [], parentSummary: boolean[] = [];
  const declaration = register.definition(plugin_id, manifest.compaction!.prompt_id);
  const side = `${plugin_id}/${declaration.prompt_id}`;
  assert.equal(declaration.reply_language, "none", "a compaction selects original passages independently of the interface language");
  const base = "system:agent-host/compaction", prose = base + ".prose";
  let compactions = 0;
  let calls = 0;
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = bodyOf(init);
    atSend.push(register.uses(side).length);
    const system = systemTextOf(body);
    if (!body.tools?.length) {
      assert.equal(system.split(declaration.body.trim()).length, 2, "one registered role-specific instruction");
      assert.ok(!system.includes(languageLine));
      assert.ok(!system.includes(UNTRUSTED_MATERIALS_NOTICE));
      assert.ok(parseFencedMaterials<{ older: unknown[] }>(body.messages[0].content).older.length > 0);
      compactions++;
      if (response === "prose") return sseResponse("Retain the corrected scope.");
      if (response === "oversize") return sseResponse("示例".repeat(25_000));
      // A selection record whose picks name nothing real: there is nothing in it to keep, so the compaction fails.
      return sseResponse('{"selections":[{"record":999,"startPart":1,"endPart":1}]}');
    }
    assert.ok(!system.includes(declaration.body.trim()));
    assert.ok(system.endsWith(languageLine));
    const seen = JSON.stringify(body.messages);
    parentSummary.push(seen.includes(register.inForce("system:agent-host", "compaction.prose").body));
    calls++;
    return calls <= files.length ? sseResponse("", { name: "read", input: { path: files[calls - 1] } }) : sseResponse("读完了，每个文件 200 行。");
  });
  const owner = { project_id: "b", plugin_id, install_id: studio ? PLUGIN_STUDIO_INSTALL_ID : "i", actor_id: "user" };
  const directory = { canonical_path: root, realpath_verified: true };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards,
    app: { appId: "a5ddd131-676a-4250-bf3e-82cc3556e2f4", appVersion: "1.0.0" },
    storageRoot: join(root, "runtime"),
    reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture",
      // The files pass the configured compaction line while still fitting the window.
      context_tokens: windowTokens, compact_at_percent: 40 }),
    resolveCredential: () => "test-only",
  });
  const host = new AgentHost({ reviews: queue, prompts: register });
  host.register(adapter);
  try {
    const session = await adapter.createSession({ ...owner, directory, title: "整理失败" });
    const started = await host.start("prologue", { ...owner, session, directory, role_id, task: `逐个读 part-0.md 到 ${files.at(-1)}，说各有多少行`, session_title: "整理失败" },
      { manifest, prompts: studio ? PLUGIN_STUDIO_PROMPTS : codingPrompts, authorizedDirectories: [root], reply_language: language });
    let view = await adapter.read(started.ref);
    for (const deadline = Date.now() + 30_000; !["completed", "failed", "cancelled"].includes(view.phase); view = await adapter.read(started.ref)) {
      if (Date.now() > deadline) throw new Error("timed out in " + view.phase);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(view.frozen.compaction?.above_tokens, windowTokens * 0.4, "the round keeps the line the person's rate gives");
    assert.ok(compactions >= 1, `expected compaction before the final answer (${calls} parent sends, ${view.phase})`);
    assert.equal(atSend[0], 0, "the role alone has not sent the compaction prompt");
    assert.equal(atSend.at(-1), 1, "compaction and any repair share one logical call");
    assert.equal(register.uses(base).length, 1);
    const notices = register.uses("system:agent-host/untrusted-materials");
    assert.deepEqual(notices.map(use => use.call_id), [register.uses(side)[0]!.call_id]);
    assert.equal(register.uses(base)[0]!.call_id, register.uses(side)[0]!.call_id);
    const languageUses = register.uses("system:agent-host/reply-language");
    assert.equal(languageUses.length, 1);
    assert.notEqual(languageUses[0]!.call_id, register.uses(side)[0]!.call_id);
    assert.equal(parentSummary[0], false);
    assert.equal(parentSummary.some(Boolean), response === "prose", "an oversized candidate that saves no space is skipped");
    assert.equal(register.uses(prose).length, Number(parentSummary.some(Boolean)));
    if (parentSummary.some(Boolean)) {
      assert.notEqual(register.uses(prose)[0]!.call_id, register.uses(side)[0]!.call_id);
      assert.equal(register.uses(prose)[0]!.call_id, register.uses(`${plugin_id}/${roleBase}`)[0]!.call_id);
    }
    assert.equal(view.phase, "completed", view.stop_reason);
    assert.equal(calls, files.length + 1, "the round went on to its answer with the history it had");
  } finally {
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("non-Anthropic model with compact_at_percent and thinking budget does not crash effectiveCompactionAboveTokens or widensFrozen; Anthropic invalid budget throws coded ActionError", async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-compaction-protocol-"));
  const modelEndpoint = await loopbackModel(t, async () => {
    const chunk = { choices: [{ index: 0, delta: { content: "done" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  }, "/v1/chat/completions");
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const directory = { canonical_path: root, realpath_verified: true };
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  let protocol: "openai-compatible" | "anthropic-compatible" = "openai-compatible";
  const adapter = await createPrologueNodeAdapter({
    permissions: queue.permissions,
    boardPermission: sameProjectBoards,
    app: { appId: "a5ddd131-676a-4250-bf3e-82cc3556e2f4", appVersion: "1.0.0" },
    storageRoot: join(root, "runtime"),
    reviewQueue: queue,
    modelConfiguration: async () => ({
      protocol,
      endpoint: modelEndpoint,
      model: "fixture",
      credential_ref: "fixture",
      context_tokens: 64_000,
      max_output_tokens: 8_192,
      compact_at_percent: 40,
      thinking: { mode: "budget" as const, budget_tokens: 16_000 },
    }),
    resolveCredential: () => "test-only",
  });
  const host = new AgentHost({ reviews: queue, prompts: declaredPrompts });
  host.register(adapter);
  try {
    const session = await adapter.createSession({ ...owner, directory, title: "non-anthropic thinking" });
    const started = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "reply done", session_title: "non-anthropic thinking" } as never,
      { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] });
    let view = await adapter.read(started.ref);
    for (const deadline = Date.now() + 20_000; !["completed", "failed", "cancelled"].includes(view.phase); view = await adapter.read(started.ref)) {
      if (Date.now() > deadline) throw new Error("timed out in " + view.phase);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(view.phase, "completed", view.stop_reason);
    assert.equal(view.frozen.compaction?.above_tokens, 25_600);

    // Anthropic with budget_tokens >= max_output_tokens must refuse with a coded ActionError (actions.input_invalid).
    protocol = "anthropic-compatible";
    await assert.rejects(
      host.start("prologue", { ...owner, session, directory, role_id: "builder", task: "reply done", session_title: "anthropic bad budget" } as never,
        { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [root] }),
      { code: "actions.input_invalid", text_key: "workbench.prologue.error.output-limit" },
    );
  } finally {
    await adapter.close();
    await rm(root, { recursive: true, force: true });
  }
});
