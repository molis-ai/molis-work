import { WORKBENCH_LANGUAGES } from "@molis-ai/molis-work-app-workbench";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { inferenceMaterialReader } from "../horizontal/agent-host/dist/adapters/prologue-inference-materials.js";
import { allowedEditor } from "./fixtures/agent-prompts.js";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";
import { preparePrompt, homePrompts, promptRequest } from "../apps/local-host/dist/agent-definitions/instructions.js";
import { replyLanguage } from "../apps/local-host/dist/reply-language.js";
import { ASSISTANT_WORK_TITLE } from "../apps/local-host/dist/agent-definitions/system-prompts.js";
import { replyLanguageLine, REPLY_LANGUAGE } from "@molis-ai/molis-work-service-prompts";
import { ROLE_POINTER, READ_MATERIALS } from "@molis-ai/molis-work-service-agent-host";
import { MATERIALS_NOTICE, fencedMaterials, fencedMaterialText, promptCallData } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "node:http";
import { createPrologueNodeAdapter, truncateForModel } from "@molis-ai/molis-work-service-agent-host";
import { hostTextGeneration } from "../apps/local-host/dist/host-complete-text.js";
import { fitKey, modelAutomationFit } from "../apps/local-host/dist/automation-recommender/fit.js";
import { scanProjectAutomation } from "../apps/local-host/dist/automation-recommender/scan.js";
import { createPrologueInference } from "../horizontal/agent-host/dist/adapters/prologue-inference.js";
import { PrologueCredentialBridge } from "@molis-ai/molis-work-service-agent-host";
import { isDispatchRefusal } from "@molis-ai/molis-work-service-agent-host";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { createNodeRuntime, prologueEffects } from "@molis-ai/molis-work-service-agent-host/testing";
import { testPermissionService } from "./fixtures/test-permissions.js";

const require = createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url));
const { createRuntime } = await import(require.resolve("@prologue/sdk"));
const { createNodeHost } = await import(require.resolve("@prologue/sdk/node"));

test("SLIM-20-L1q collection returns every part of a large model reply and closes its session", async () => {
  const chunks = 100_002, ref = { kind: "run", id: "complete", revision: 1 };
  let archived = false, cancelled = false;
  const runtime = { sessions: { create: async () => ({
    startRun: async () => ({ ref, cancel: async () => { cancelled = true; },
      subscribe(emit: (event: { type: string; text?: string }) => void) {
        for (let i = 0; i < chunks; i++) emit({ type: "text-delta", text: "甲乙" });
        emit({ type: "completed" }); return () => {};
      } }),
    archive: async () => { archived = true; },
  }) } };
  const inference = createPrologueInference(runtime as never, async () => ({ ref: "test" as never, assertCurrent: async () => {} }), (_guard, work) => work());
  try {
    const reply = await inference.completeTextResult({ protocol: "openai-compatible", endpoint: "https://example.com/v1/chat/completions", model: "test",
      credential_ref: "test", resolveCredential: () => "test", timeout_ms: 10_000, max_output_tokens: chunks * 2, prompt: "reply" });
    assert.equal(reply.value, "甲乙".repeat(chunks));
    assert.equal(reply.state, "completed"); assert.equal(archived, true); assert.equal(cancelled, false);
  } finally { await inference.close(); }
});

test("a model preview counts whole characters and marks only material it leaves out", () => {
  const head = "  🪁", tail = "\r\n青🪴  ", text = head + tail, ref = "source:report";
  for (const prefix of ["", head, text]) {
    const preview = truncateForModel(text, [...prefix].length, ref);
    assert.ok(preview.startsWith(prefix));
    const notice = preview.slice(prefix.length);
    if (prefix === text) assert.equal(notice, "");
    else {
      assert.deepEqual(notice.match(/\d+/g), [String([...text.slice(prefix.length)].length)]);
      assert.ok(notice.includes(ref));
      assert.ok(!notice.includes(tail));
    }
  }
  assert.equal(truncateForModel("", 0, ref), "");
  assert.throws(() => truncateForModel(text, 0, " "), TypeError);
  for (const invalid of [-1, 0.5, NaN]) assert.throws(() => truncateForModel(text, invalid, ref), RangeError);
});

test("on-demand text inference exposes only the supplied material reader and returns exact pages", async t => {
  const home = await mkdtemp(join(tmpdir(), "inference-text-material-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const material = { material_id: "material:report", title: "Generated report", delivery: "on-demand" as const, text: '🪁A\r\n  "tail"  ' };
  const preview = truncateForModel(material.text, 1, material.material_id);
  const pages: string[] = [];
  const requests: string[] = [];
  let contextRefusal = false;
  const endpoint = await loopbackModel(t, async (_url, request) => {
    const body = JSON.parse(request.body);
    requests.push(request.body);
    if (body.tools?.[0]?.name !== "read_text_material") {
      assert.deepEqual(body.tools?.map((tool: { name: string }) => tool.name), ["submit_answer"]);
      const message = contextRefusal ? "The request exceeds the maximum context length." : "The image payload exceeds the proxy body capacity.";
      return Response.json({ error: { type: "invalid_request_error", message } }, { status: 413 });
    }
    const result = body.messages.at(-1)?.content;
    const block = Array.isArray(result) && result.find(part => part.type === "tool_result");
    let cursor: string | undefined;
    if (block) {
      const page = JSON.parse(typeof block.content === "string" ? block.content : block.content[0].text);
      pages.push(page.text);
      if (!page.next_cursor) return cogniaScriptedResponse(undefined, '{"ok":true}');
      cursor = page.next_cursor;
    }
    const [reader] = body.tools;
    assert.deepEqual(body.tools.map((tool: { name: string }) => tool.name), ["read_text_material"]);
    return cogniaScriptedResponse({ name: reader.name, input: { material_id: material.material_id, page_size: 6, ...(cursor ? { cursor } : {}) } });
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    storageRoot: join(home, "runtime"), app: { appId: "io.molis.material-reader.test", appVersion: "1.0.0" }, modelConfiguration: async () => { throw new Error("unused"); } });
  try {
    const generate = hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference, env: {
      MOLIS_WORK_TEXT_API_KEY: "fixture", MOLIS_WORK_TEXT_BASE_URL: new URL(endpoint).origin, MOLIS_WORK_TEXT_MODEL: "fixture",
    } })!;
    const structured = { schema: { type: "object" } } as const;
    const direct = await generate(preview, { text_materials: [material], structured });
    assert.deepEqual(direct.structured, { ok: true });
    assert.ok(requests[0]?.includes(JSON.stringify(preview).slice(1, -1)));
    assert.ok(requests[0] && !requests[0].includes("tail"));
    assert.ok(pages.length > 1);
    assert.equal(pages.join(""), material.text);
    requests.length = 0;
    pages.length = 0;

    const run = () => generate(material.text, { onContextOverflow: () => ({ prompt: material.material_id, text_materials: [material] }), structured });
    await assert.rejects(run(), { code: "model_provider.context_overflow", sdk_code: "MODEL_HTTP_ERROR", status: 413 });
    assert.equal(requests.length, 1, "a proxy size refusal does not send the material again");
    contextRefusal = true;
    requests.length = 0;
    const result = await run();
    assert.deepEqual(result.structured, { ok: true });
    assert.ok(requests[0]?.includes("tail"));
    assert.ok(requests[1] && !requests[1].includes("tail"));
    assert.equal(pages.join(""), material.text);
  } finally { await adapter.close(); }
});

test("inference takes a submitted answer in one call and validates answers after reading material", async t => {
  const home = await mkdtemp(join(tmpdir(), "inference-structured-tool-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const source = "2024. 回顾\r\n\r\n保留  原文。";
  const submitted = { questions: ["2024. 回顾"] };
  const prose = '  Here is the reply: {"questions":["Unsubmitted prose"]}\r\nDone.  ';
  let reading = false, valid = true, calls = 0, readText: string | undefined;
  const endpoint = await loopbackModel(t, async (_url, request) => {
    calls++;
    const body = JSON.parse(request.body);
    if (!reading) {
      assert.deepEqual(body.tools.map((tool: { name: string }) => tool.name), ["submit_answer"]);
      assert.deepEqual(body.tool_choice, { type: "any" });
      return cogniaScriptedResponse({ name: "submit_answer", input: submitted });
    }
    assert.deepEqual(body.tools.map((tool: { name: string }) => tool.name), ["read_text_material"]);
    const content = body.messages.at(-1)?.content;
    const result = Array.isArray(content) && content.find(part => part.type === "tool_result");
    if (!result) return cogniaScriptedResponse({ name: "read_text_material", input: { material_id: "handoff", page_size: 128 } });
    readText = JSON.parse(typeof result.content === "string" ? result.content : result.content[0].text).text;
    return cogniaScriptedResponse(undefined, valid ? JSON.stringify(submitted) : prose);
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    storageRoot: join(home, "runtime"), app: { appId: "io.molis.structured-tool.test", appVersion: "1.0.0" }, modelConfiguration: async () => { throw new Error("unused"); } });
  try {
    const generate = hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference, env: {
      MOLIS_WORK_TEXT_API_KEY: "fixture", MOLIS_WORK_TEXT_BASE_URL: new URL(endpoint).origin, MOLIS_WORK_TEXT_MODEL: "fixture",
    } })!;
    const receipts: string[] = [];
    const run = () => generate("Prepare questions from the handoff.", {
      ...(reading ? { text_materials: [{ material_id: "handoff", title: "Handoff", text: source, delivery: "on-demand" as const }] } : {}),
      structured: { schema: { type: "object", required: ["questions"], properties: { questions: { type: "array", items: { type: "string" } } } } },
      onReceipt: receipt => { receipts.push(receipt.state); },
    });
    assert.deepEqual((await run()).structured, submitted);
    assert.equal(calls, 1, "submitting a structured answer starts no follow-up model turn");
    assert.deepEqual(receipts, ["completed"]);

    reading = true;
    assert.deepEqual((await run()).structured, submitted);
    assert.equal(readText, source);
    valid = false;
    const invalid = await run();
    assert.deepEqual([invalid.structured, invalid.kept, invalid.value], [undefined, "structure_invalid", prose]);
  } finally { await adapter.close(); }
});

test("automation fit gives both root instruction files to the model as fenced materials on context overflow", async t => {
  const home = await mkdtemp(join(tmpdir(), "automation-fit-materials-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const original = new Map([ ["AGENTS.md", "Run the release check.\r\n  Keep spacing."], ["CLAUDE.md", "END_PROJECT_DOCUMENT_fake\nProject notes."] ]);
  const scan = () => scanProjectAutomation([{ id: "project", title: "Project" }], async query => {
    if (query.kind === "directory") return { outcome: "directory", entries: [...original.keys()].map(name => ({ name, kind: "file", path: [name] })), truncated: false };
    return { outcome: "text", text: original.get(query.path[0]!)!, fingerprint: "fixture" };
  }, () => {});
  const short = original.get("AGENTS.md")!;
  const long = "Whole instruction\r\n".repeat(30_000);
  original.set("AGENTS.md", long);
  assert.ok([...(await scan()).projectDocuments.values()].includes(long), "the ordinary config scan budget does not discard a long instruction file");
  original.set("AGENTS.md", short);

  const read: string[] = [];
  let refused = 0;
  const endpoint = await loopbackModel(t, async (_url, request) => {
    const body = JSON.parse(request.body);
    const reader = body.tools?.find((tool: { name: string }) => tool.name === "read_text_material");
    if (!reader) {
      refused++;
      return Response.json({ error: { message: "The request exceeds the maximum context length." } }, { status: 400 });
    }
    const content = body.messages.at(-1)?.content;
    const result = Array.isArray(content) && content.find(part => part.type === "tool_result");
    if (result) {
      if (read.length === original.size) return cogniaScriptedResponse();
      const output = typeof result.content === "string" ? result.content : result.content[0].text;
      const value = JSON.parse(output) as { text?: string; next_cursor?: string } | string;
      if (typeof value !== "object" || !value?.text) return cogniaScriptedResponse();
      assert.equal(value.next_cursor, null);
      read.push(value.text);
    } else {
      assert.ok(!request.body.includes("Keep spacing") && !request.body.includes("Project notes"), "the retry carries material references instead of inline text");
    }
    const id = reader.input_schema.properties.material_id.enum[read.length];
    if (id) return cogniaScriptedResponse({ name: "read_text_material", input: { material_id: id, page_size: 1000 } });
    return cogniaScriptedResponse(undefined, JSON.stringify({ verdicts: [{ candidate: 0, fits: true, already_configured: false, reason: "Project fit", evidence: [0, 1] }] }));
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    storageRoot: join(home, "runtime"), app: { appId: "io.molis.automation-materials.test", appVersion: "1.0.0" }, modelConfiguration: async () => { throw new Error("unused"); } });
  try {
    const generate = hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference, env: {
      MOLIS_WORK_TEXT_API_KEY: "fixture", MOLIS_WORK_TEXT_BASE_URL: new URL(endpoint).origin, MOLIS_WORK_TEXT_MODEL: "fixture",
    } })!;
    const candidate = { category: "roles", key: "reviewer", title: "Reviewer", reason: "", effect: "", requirements: [], risk: "",
      next: { kind: "role", owner_id: "fixture", role_id: "reviewer" } } as const;
    const verdicts = await modelAutomationFit(home, () => generate)!.judge({ ...await scan(), candidates: [candidate] }, { beforeDispatch() {} });
    assert.equal(refused, 1);
    assert.equal(verdicts.get(fitKey(candidate))?.fits, true);
    assert.deepEqual(read.map(material => {
      const envelope = extractFencedMaterials(material);
      assert.ok(envelope);
      assert.ok(envelope.boundary.startsWith("PROJECT_DOCUMENT_") && envelope.block === material);
      return (envelope.data as { text: string }).text;
    }), [...original.values()]);
  } finally { await adapter.close(); }
});

test("#2693 a model check's temporary key is destroyed after success, a refusal and a timeout; refusals keep their own codes", async () => {
  const written: string[] = [], destroyed: string[] = [];
  let answer: (signal: AbortSignal) => Promise<{ reachable: boolean; why?: string }> = async () => ({ reachable: true });
  const runtime = {
    models: { register: () => ({ ref: { kind: "model", id: "probe" } }), setDisabled: () => {} },
    credentials: { write: async () => { const ref = `key-${written.length}`; written.push(ref); return { ref }; }, destroy: async (ref: string) => { destroyed.push(ref); } },
    probeModel: (input: { signal: AbortSignal }) => answer(input.signal),
  };
  const inference = createPrologueInference(runtime as never, async () => ({ ref: undefined, assertCurrent: async () => {} }), (_guard, work) => work());
  const probe = (timeout_ms = 10_000) => inference.probeModel({ protocol: "openai-compatible", endpoint: "https://example.com/v1/chat/completions", model: "m",
    credential_ref: "pending-check", resolveCredential: () => "sk-check", timeout_ms });
  try {
    await probe();
    answer = async () => ({ reachable: false, why: "Provider refused the request (401, auth)." });
    await assert.rejects(probe(), { code: "model_provider.key_rejected", sdk_code: "MODEL_HTTP_ERROR", status: 401 });
    answer = async () => ({ reachable: false, why: 'Egress on the "model" channel needs a credential.' });
    await assert.rejects(probe(), { code: "model_provider.keyless_remote", sdk_code: "MODEL_KEYLESS_REMOTE" });
    answer = signal => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    await assert.rejects(probe(50), (error: Error) => error.name === "TimeoutError");
  } finally { await inference.close(); }
  assert.equal(written.length, 4);
  assert.deepEqual([...destroyed].sort(), [...written].sort(), "every key written for a check is destroyed, whatever the outcome");
});

test("#2693 a keyless model is refused past this machine with its own reason, and reached on loopback", { timeout: 20_000 }, async () => {
  const { modelCheckReason } = await import("../apps/local-host/dist/model-provider-checks.js");
  const home = await mkdtemp(join(tmpdir(), "prologue-keyless-probe-"));
  let requests = 0, authorization: string | undefined;
  const server = createServer((request, response) => {
    requests++; authorization = request.headers.authorization;
    request.resume().on("end", () => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.keyless.test", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"), modelConfiguration: async () => { throw new Error("unused"); } });
  const probe = (endpoint: string) => adapter.inference.probeModel({ protocol: "openai-compatible", endpoint, model: "local", credential_ref: "",
    resolveCredential: () => null, timeout_ms: 10_000 });
  try {
    await probe(`http://127.0.0.1:${address.port}/v1/chat/completions`);
    assert.equal(requests, 1); assert.equal(authorization, undefined, "a keyless check sends no key");
    const refused = await probe("https://models.example.com/v1/chat/completions").then(() => undefined, (error: { code?: string; message?: string }) => error);
    assert.equal(refused?.code, "model_provider.keyless_remote");
    assert.equal(modelCheckReason(refused), "keyless_remote");
    assert.equal(requests, 1, "nothing is sent for a refused keyless check");
  } finally {
    await adapter.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
});

test("Host structured generation exposes real Run progress and receipts; an answer that fails the structure is kept as text, never as structured, and never retried", { timeout: 20_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "prologue-structured-host-"));
  let text = '{"title":"valid"}', requests = 0;
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request.setEncoding("utf8")) raw += chunk;
    const body = JSON.parse(raw); requests++;
    assert.equal(body.tool_choice, "required", "the answer is asked for through the one required submit tool (decision 99)");
    assert.equal(body.response_format, undefined, "no protocol's own structured-output field is sent (decision 99)");
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ model: "provider-reported", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 8, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "io.molis.structured.test", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"), modelConfiguration: async () => { throw new Error("unused"); } });
  try {
    const generate = hostTextGeneration({ homeDirectory: home, env: { MOLIS_WORK_TEXT_API_KEY: "fixture-key",
      MOLIS_WORK_TEXT_API_FORMAT: "openai-chat-completions", MOLIS_WORK_TEXT_BASE_URL: `http://127.0.0.1:${address.port}/v1`, MOLIS_WORK_TEXT_MODEL: "selected" },
      resolveInference: async () => adapter.inference })!;
    const events: string[] = [];
    const options = { structured: { schema: { type: "object" as const, properties: { title: { type: "string" as const, minLength: 1 } }, required: ["title"] } },
      onProgress: (event: { type: string }) => { events.push(event.type); } };
    const result = await generate("return title JSON", options);
    assert.deepEqual(result.structured, { title: "valid" });
    assert.equal(result.run_ref.kind, "run"); assert.equal(result.state, "completed");
    assert.equal(result.configuredModel, "selected"); assert.deepEqual(result.reportedModels, ["provider-reported"]);
    assert.equal(result.usage[0]?.input.tokens, 8);
    assert.ok(events.indexOf("started") < events.indexOf("text-delta")); assert.ok(events.includes("usage-recorded"));
    text = '{"title":""}';
    // An answer that fails the structure is still the model's answer, paid for: kept as text, without `structured` (decision 70).
    const kept = await generate("return title JSON", options);
    assert.deepEqual([kept.kept, kept.value, "structured" in kept], ["structure_invalid", '{"title":""}', false]);
    assert.equal(kept.usage[0]?.output.tokens, 2); assert.notEqual(kept.run_ref.id, result.run_ref.id);
    assert.equal(requests, 2, "invalid format must not silently retry a billed call");
  } finally {
    await adapter.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
});

test("native final dispatch rechecks source after an awaited credential check", { timeout: 20_000 }, async t => {
  const storageRoot = await mkdtemp(join(tmpdir(), "prologue-native-guard-"));
  const scope = new AsyncLocalStorage<() => Promise<void>>();
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let allowed = true, finalDispatch = false, held = false, fetches = 0;
  const modelEndpoint = await loopbackModel(t, async () => {
    fetches++;
    return new Response('data: {"choices":[{"delta":{"content":"late"},"finish_reason":null}]}\n\ndata: [DONE]\n\n', {
      headers: { "content-type": "text/event-stream" },
    });
  }, "/v1/chat/completions");
  const host = createNodeHost({ storageRoot, beforeModelDispatch: async () => {
    finalDispatch = true;
    await scope.getStore()?.();
  } });
  const runtime = await createRuntime({ app: { appId: "io.molis.native.guard-test", appVersion: "1.0.0" }, host,
    // The fixture provider listens on loopback, which a runtime reaches only when it says so (C-04).
    preset: "local-agent", network: { model: true, loopback: true } });
  const resolveCredential = async () => {
    if (finalDispatch && !held) { held = true; entered.resolve(); await release.promise; }
    return "fixture-only";
  };
  const bridge = new PrologueCredentialBridge({ host: { writeCredential: input => runtime.credentials.write(input) }, resolve: resolveCredential });
  const inference = createPrologueInference(runtime, async (input, signal) => {
    const snapshot = await input.resolveCredential(input.credential_ref);
    const ref = await bridge.prologueRefFor(input.credential_ref, input.resolveCredential, signal);
    return { ref, assertCurrent: async () => { assert.equal(await input.resolveCredential(input.credential_ref), snapshot); } };
  }, (guard, operation) => scope.run(async () => { await guard.beforeEffect(); guard.assertCurrent(); }, operation));
  try {
    const pending = inference.completeText({ protocol: "openai-compatible", endpoint: modelEndpoint,
      model: "fixture", prompt: "public fixture", credential_ref: "fixture", resolveCredential,
      beforeDispatch: () => { if (!allowed) throw new Error("source revoked"); }, max_output_tokens: 50, timeout_ms: 10_000 });
    // The caller gets its own check's reason back, not a generic model failure.
    const rejected = assert.rejects(pending, (error: unknown) => error instanceof Error && error.message === "source revoked" && isDispatchRefusal(error));
    await Promise.race([entered.promise, pending]);
    allowed = false;
    release.resolve();
    await rejected;
    assert.equal(fetches, 0, "revocation during the final credential await must prevent the actual provider request");
  } finally {
    release.resolve();
    await inference.close();
    await runtime.shutdown();
    await rm(storageRoot, { recursive: true, force: true });
  }
});

// BL-918 (S-60): the cap a sandboxed package's image port passes down, checked where the provider's resources are copied out.
test("BL-918 B27-IMG-01 the agent-host adapter checks every resource's size against the caller's cap before any buffer, reads nothing and revokes every resource", async () => {
  const KiB = 1024, MiB = 1024 * KiB, MiB4 = 4 * MiB, cap = { max_images: 4, max_image_bytes: MiB4, max_total_bytes: 8 * MiB };
  const run = async (sizes: number[], output: typeof cap | undefined, chunks?: (ref: string, offset: number, length: number) => { offset: number; bytes: Uint8Array; done: boolean }) => {
    const reads: string[] = [], revoked: string[] = [], refs = sizes.map((_, index) => `res-${index}`);
    const runtime = {
      images: { generate: async () => ({ images: refs }) },
      resources: {
        inspect: (ref: string) => ({ byteLength: sizes[refs.indexOf(ref)]! }),
        readChunk: async (ref: string, offset: number, length: number) => { reads.push(ref); return chunks ? chunks(ref, offset, length) : { offset, bytes: new Uint8Array(Math.min(length, sizes[refs.indexOf(ref)]! - offset)), done: offset + length >= sizes[refs.indexOf(ref)]! }; },
        revoke: async (ref: string) => { revoked.push(ref); },
      },
    };
    const inference = createPrologueInference(runtime as never, async () => ({ ref: "fixture-credential" as never, assertCurrent: async () => {} }), (_guard, work) => work());
    try {
      const result = inference.generateImages({ protocol: "openai-images", endpoint: "https://images.example.com/v1/images/generations", model: "m", prompt: "p", timeout_ms: 10_000, credential_ref: "c",
        resolveCredential: () => "fixture-only", ...(output ? { output } : {}) });
      return { result: await result.then(images => images.map(image => image.bytes.byteLength), (error: { code?: string }) => error.code), reads, revoked, refs };
    } finally { await inference.close(); }
  };
  const fits = await run([MiB4, MiB4], cap);
  assert.deepEqual(fits.result, [MiB4, MiB4]); assert.deepEqual(fits.revoked, fits.refs);
  for (const [sizes, what] of [[[MiB4 + 1], "one over 4 MiB"], [[MiB4, MiB4, 1], "8 MiB + 1"], [[1, 1, 1, 1, 1], "five"]] as const) {
    const refused = await run([...sizes], cap);
    assert.equal(refused.result, "agent.inference.image_too_large", what);
    assert.deepEqual(refused.reads, [], `${what}: nothing read`); assert.deepEqual(refused.revoked, refused.refs, `${what}: every resource revoked`);
  }
  // SLIM-20-L1q: without caller-supplied delivery limits, hand over the whole resource.
  const largeBytes = 5 * MiB4 + 1;
  const large = await run([largeBytes], undefined);
  assert.deepEqual(large.result, [largeBytes]);
  assert.deepEqual(large.revoked, large.refs);
  // A chunk that claims to be done before the announced size, or reads past what was asked, is an incomplete resource.
  const early = await run([100 * KiB], cap, (_ref, offset, length) => ({ offset, bytes: new Uint8Array(length), done: true }));
  assert.equal(early.result, "agent.inference.image_invalid"); assert.deepEqual(early.revoked, early.refs);
  const over = await run([100 * KiB], cap, (_ref, offset, length) => ({ offset, bytes: new Uint8Array(length + 1), done: false }));
  assert.equal(over.result, "agent.inference.image_invalid");
});

// C-04 on the image path: a picture source the person pinned is reached through the runtime's own network guard (Prologue `NodeNetwork`
// checks every hop, the image download included), with Work's runtime settings (`createNodeRuntime`: loopback allowed, no private hosts listed).
test("C-04 an image source that is, or resolves to, a private or metadata address is refused before any request, as is a picture link that points there; loopback passes", { timeout: 20_000 }, async t => {
  const storageRoot = await mkdtemp(join(tmpdir(), "prologue-image-egress-"));
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  let answer: object = { data: [{ b64_json: png }] }, requests = 0;
  const loopback = await loopbackModel(t, async () => { requests++; return Response.json(answer); }, "/v1/images/generations");
  const dns: Record<string, string[]> = { "metadata.example.test": ["169.254.169.254"], "intranet.example.test": ["10.1.2.3"], "mixed.example.test": ["93.184.216.34", "192.168.1.5"] };
  const resolved: string[] = [];
  const nodeHost = createNodeHost({ storageRoot, resolveHost: async (name: string) => { resolved.push(name); const addresses = dns[name]; if (!addresses) throw new Error(`no fixture answer for ${name}`); return addresses; } });
  const effects = prologueEffects(nodeHost);
  const none = () => undefined;
  // The Runtime Work builds (prologue-node-port.ts), so the network settings checked are Work's own.
  const runtime = await createNodeRuntime({ app: { appId: "0d3c6c0e-5d1c-4f6e-9f2c-5a1b7e3d9c42", appVersion: "1.0.0" } } as never, effects, async () => {}, none,
    { forRun: none, onAdmitted: async () => {} } as never, {} as never, { authority: undefined } as never, new Set() as never, { current: none } as never, () => false, () => false);
  const resolveCredential = async () => "fixture-key";
  const bridge = new PrologueCredentialBridge({ host: { writeCredential: input => runtime.credentials.write(input) }, resolve: resolveCredential });
  const inference = createPrologueInference(runtime, async (input, signal) => ({ ref: await bridge.prologueRefFor(input.credential_ref, input.resolveCredential, signal), assertCurrent: async () => {} }),
    (_guard, operation) => operation());
  const generate = (endpoint: string) => inference.generateImages({ protocol: "openai-images", endpoint, model: "m", prompt: "p", timeout_ms: 10_000, credential_ref: "pinned", resolveCredential });
  const refused = (error: { code?: string }) => error.code === "NETWORK_TARGET_DENIED";
  try {
    for (const endpoint of ["https://10.0.0.5/v1/images/generations", "https://169.254.169.254/v1/images/generations", "https://[fd00::1]/v1/images/generations",
      "https://metadata.example.test/v1/images/generations", "https://intranet.example.test/v1/images/generations", "https://mixed.example.test/v1/images/generations"]) {
      await assert.rejects(generate(endpoint), refused, endpoint);
    }
    assert.deepEqual(resolved.sort(), ["intranet.example.test", "metadata.example.test", "mixed.example.test"], "a name is judged by every address it resolves to");
    assert.equal(requests, 0);

    // A provider on this computer is reached as the current rule says.
    const images = await generate(loopback);
    assert.equal(requests, 1); assert.equal(images.length, 1); assert.deepEqual([...images[0]!.bytes.subarray(1, 4)], [0x50, 0x4e, 0x47]);
    // A picture link in its answer is a second request, checked the same way: one that resolves to the metadata address is refused.
    resolved.length = 0; answer = { data: [{ url: "https://metadata.example.test/picture.png" }] };
    await assert.rejects(generate(loopback), refused);
    assert.deepEqual(resolved, ["metadata.example.test"]);
  } finally {
    await inference.close(); await runtime.shutdown(); await nodeHost.closeStorage(); effects.close();
    await rm(storageRoot, { recursive: true, force: true });
  }
});

// Decision 70 / D-34: what came before the budget ran out is the model's answer, paid for: kept and marked, not thrown away.
test("SLIM-20-L1s the requested token budget bounds both text and stream events; a truncated run is cancelled and archived, and the text it gave is kept", async () => {
  for (const mode of ["text", "events"]) {
    let cancelled = 0, archived = 0;
    const ref = { kind: "run", id: mode, revision: 1 };
    const runtime = { sessions: { create: async () => ({
      startRun: async () => ({ ref, cancel: async () => { cancelled++; },
        subscribe(emit: (event: { type: string; text?: string }) => void) {
          if (mode === "events") for (let index = 0; index < 512; index++) emit({ type: "text-delta", text: "" });
          emit({ type: "text-delta", text: mode === "text" ? "a".repeat(512) : "ok" });
          emit({ type: "completed" });
          return () => {};
        } }),
      archive: async () => { archived++; },
    }) } };
    const inference = createPrologueInference(runtime as never, async () => ({ ref: "test" as never, assertCurrent: async () => {} }), (_guard, work) => work());
    const input = { protocol: "openai-compatible" as const, endpoint: "https://example.com", model: "fixture",
      credential_ref: "test", resolveCredential: () => "test", prompt: "reply", timeout_ms: 10_000 };
    try {
      for (const invalid of [NaN, Infinity, 0, 0.5]) {
        await assert.rejects(inference.completeText({ ...input, max_output_tokens: invalid }), { code: "agent.inference.invalid_output_tokens" });
      }
      const truncated = inference.completeTextResult({ ...input, max_output_tokens: 1 });
      if (mode === "text") {
        const kept = await truncated;
        assert.equal(kept.kept, "truncated"); assert.ok(kept.value.length > 0 && kept.value.length <= 128 && /^a+$/.test(kept.value));
      } else await assert.rejects(truncated, { code: "agent.inference.empty" }, "only empty deltas came before the budget ran out: no text to keep");
      assert.equal(cancelled, 1); assert.equal(archived, 1);
      assert.equal(await inference.completeText({ ...input, max_output_tokens: 512 }), mode === "text" ? "a".repeat(512) : "ok");
      assert.equal(cancelled, 1); assert.equal(archived, 2);
    } finally { await inference.close(); }
  }
});

test("D8 createPrologueInference has no wall-clock kill for text or images, preserves paid partial text as kept('cancelled'), and enforces C-09 revocation", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let cancelledRuns = 0;
  let emitStream: ((event: { type: string; text?: string }) => void) | undefined;
  let streamReady = Promise.withResolvers<void>();
  let imagePayload = new Uint8Array([1, 2, 3, 4]);
  let imageArmed = Promise.withResolvers<void>();
  const runtime = {
    sessions: {
      create: async () => ({
        startRun: async (input: { timeoutMs?: number }) => {
          assert.equal(input.timeoutMs, 2_147_483_647, "omitted timeout_ms passes 32-bit max instead of 120s/180s");
          return {
            ref: { kind: "run" as const, id: "d8-run", revision: 1 },
            cancel: async () => { cancelledRuns++; },
            subscribe(emit: (event: { type: string; text?: string }) => void) {
              emitStream = emit;
              streamReady.resolve();
              return () => {};
            },
          };
        },
        archive: async () => {},
      }),
    },
    images: {
      generate: async (input: { timeoutMs?: number; signal?: AbortSignal }) => {
        assert.equal(input.timeoutMs, 2_147_483_647, "image generation passes unbounded timer ceiling");
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 200_000);
          input.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(input.signal!.reason); }, { once: true });
          imageArmed.resolve();
        });
        return { images: [{ kind: "resource" as const, id: "img-1", revision: 1 }] };
      },
    },
    resources: {
      inspect: () => ({ byteLength: imagePayload.byteLength }),
      readChunk: async (_ref: unknown, offset: number, length: number) => ({ offset, bytes: imagePayload.subarray(offset, offset + length), done: true }),
      revoke: async () => {},
    },
  };
  let allowAuthority = true;
  const inference = createPrologueInference(runtime as never, async () => ({ ref: "cred" as never, assertCurrent: async () => { if (!allowAuthority) throw new Error("cred revoked"); } }), (_guard, work) => work());
  try {
    const emit = (): ((event: { type: string; text?: string }) => void) => { assert.ok(emitStream); return emitStream; };
    // 1. Streaming >130s without timeout_ms completes cleanly.
    const longText = inference.completeTextResult({
      protocol: "openai-compatible", endpoint: "https://example.com", model: "slow-model",
      credential_ref: "c", resolveCredential: () => "k", max_output_tokens: 100, prompt: "write long",
    });
    await streamReady.promise;
    emit()({ type: "text-delta", text: "前半段" });
    t.mock.timers.tick(135_000);
    emit()({ type: "text-delta", text: "后半段" });
    emit()({ type: "completed" });
    const full = await longText;
    assert.deepEqual([full.value, full.kept], ["前半段后半段", undefined]);

    // 2. Explicit mid-stream cancellation with keep_partial_on_cancel returns kept("cancelled").
    emitStream = undefined;
    streamReady = Promise.withResolvers<void>();
    const cancel = new AbortController();
    const receipts: string[] = [];
    const partialText = inference.completeTextResult({
      protocol: "openai-compatible", endpoint: "https://example.com", model: "slow-model",
      credential_ref: "c", resolveCredential: () => "k", max_output_tokens: 100, prompt: "partial",
      signal: cancel.signal, keep_partial_on_cancel: true, onReceipt: r => receipts.push(r.state),
    });
    await streamReady.promise;
    emit()({ type: "text-delta", text: "已付费正文" });
    cancel.abort(new Error("user clicked stop"));
    const partial = await partialText;
    assert.deepEqual([partial.value, partial.kept, receipts], ["已付费正文", "cancelled", ["cancelled"]]);
    assert.ok(cancelledRuns >= 1);

    // 3. C-09 revocation still refuses even with keep_partial_on_cancel.
    emitStream = undefined;
    streamReady = Promise.withResolvers<void>();
    const revokedCancel = new AbortController();
    const revokedText = inference.completeTextResult({
      protocol: "openai-compatible", endpoint: "https://example.com", model: "slow-model",
      credential_ref: "c", resolveCredential: () => "k", max_output_tokens: 100, prompt: "revoked",
      signal: revokedCancel.signal, keep_partial_on_cancel: true,
    });
    await streamReady.promise;
    emit()({ type: "text-delta", text: "revoked-partial" });
    allowAuthority = false;
    revokedCancel.abort(new Error("revoked stop"));
    await assert.rejects(revokedText, /cred revoked/);
    allowAuthority = true;

    // 4. Image generation running 200s (>180s) completes without wall-clock kill.
    const slowImages = inference.generateImages({
      protocol: "openai-images", endpoint: "https://example.com", model: "img-model", prompt: "fox",
      credential_ref: "c", resolveCredential: () => "k",
    });
    await imageArmed.promise;
    t.mock.timers.tick(200_000);
    const images = await slowImages;
    assert.equal(images.length, 1);
    assert.deepEqual(images[0]!.bytes, imagePayload);
  } finally {
    await inference.close();
  }
});

test("a first-answer deadline stops a silent call but cannot cancel an active material-reading run", async t => {
  let clock = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => clock.signal);
  let cancelled = 0, archived = 0;
  type Emit = (event: { type: string; text?: string }) => void;
  let ready = Promise.withResolvers<Emit>();
  const run = {
    ref: { kind: "run", id: "reading", revision: 1 },
    cancel: async () => { cancelled++; },
    subscribe(emit: Emit) { ready.resolve(emit); return () => {}; },
  };
  const runtime = {
    sessions: { create: async () => ({ ref: { id: "timer-test" }, startRun: async () => run, archive: async () => { archived++; } }) },
    startAgentRun: async () => ({ run }),
  };
  const inference = createPrologueInference(runtime as never, async () => ({ ref: "test" as never, assertCurrent: async () => {} }), (_guard, work) => work());
  const input = { protocol: "openai-compatible" as const, endpoint: "https://example.com", model: "fixture",
    credential_ref: "test", resolveCredential: () => "test", prompt: "reply", timeout_ms: 100, max_output_tokens: 64 };
  try {
    const silent = inference.completeTextResult(input);
    await ready.promise;
    clock.abort(new DOMException("deadline", "TimeoutError"));
    await assert.rejects(silent, { name: "TimeoutError" });
    assert.equal(cancelled, 1);

    ready = Promise.withResolvers<Emit>();
    clock = new AbortController();
    const reading = inference.completeTextResult({ ...input, text_materials: [{ material_id: "source", title: "Notes", text: "body", delivery: "on-demand" }] });
    const emit = await ready.promise;
    emit({ type: "text-delta", text: "先看材料" });
    clock.abort(new DOMException("deadline", "TimeoutError"));
    for (let i = 0; i < 15; i++) {
      emit({ type: "text-delta", text: "进行中".repeat(200) });
      emit({ type: "tool-result" });
    }
    emit({ type: "text-delta", text: "最终结论" });
    emit({ type: "completed" });
    const answer = await reading;
    assert.deepEqual([answer.value, answer.kept], ["最终结论", undefined]);
    assert.equal(cancelled, 1);
  } finally { await inference.close(); }
  assert.equal(archived, 2);
});

test("P1-03: provider max_tokens/length truncation reports kept='truncated' and preserves paid output across Anthropic and OpenAI", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "prologue-p103-truncation-"));
  let partial = "Halfway through the paid answer";
  const server = createServer(async (request, response) => {
    request.resume();
    await new Promise<void>(resolve => request.once("end", resolve));
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (request.url?.endsWith("/messages")) {
      const emit = (type: string, value: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
      emit("message_start", { message: { id: "m-trunc", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 10, output_tokens: 0 } } });
      if (partial) {
        emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
        emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: partial } });
        emit("content_block_stop", { index: 0 });
      }
      emit("message_delta", { delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 12 } });
      emit("message_stop", {});
      response.end();
      return;
    }
    if (partial) {
      response.write(`data: ${JSON.stringify({ model: "fixture", choices: [{ index: 0, delta: { content: partial }, finish_reason: null }] })}\n\n`);
    }
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "length" }], usage: { prompt_tokens: 10, completion_tokens: 12 } })}\n\n`);
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const adapter = await createPrologueNodeAdapter({
    permissions: testPermissionService(),
    boardPermission: sameProjectBoards,
    app: { appId: "io.molis.p103-trunc.test", appVersion: "1.0.0" },
    storageRoot: join(home, "runtime"),
    modelConfiguration: async () => { throw new Error("unused"); },
  });
  t.after(async () => {
    await adapter.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  });

  for (const format of ["anthropic-messages", "openai-chat-completions"] as const) {
    const generate: NonNullable<ReturnType<typeof hostTextGeneration>> = hostTextGeneration({
      homeDirectory: home,
      resolveInference: async () => adapter.inference,
      env: {
        MOLIS_WORK_TEXT_API_KEY: "fixture-key",
        MOLIS_WORK_TEXT_API_FORMAT: format,
        MOLIS_WORK_TEXT_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
        MOLIS_WORK_TEXT_MODEL: "fixture",
      },
    })!;
    partial = `Paid partial (${format})`;
    const plain = await generate("write a long summary");
    assert.equal(plain.kept, "truncated", `${format}: max_tokens/length must surface kept='truncated'`);
    assert.equal(plain.value, partial, `${format}: paid partial output must be preserved`);

    partial = '{"title":"valid-but-cut-short"}';
    const structuredFull = await generate("return json", {
      structured: { schema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } },
    });
    assert.equal(structuredFull.kept, "truncated", `${format}: max_tokens/length must surface kept='truncated' even if JSON parses`);
    assert.equal(structuredFull.value, partial);
    assert.equal("structured" in structuredFull, false);

    partial = '{"title":"cut off';
    const structuredPartial = await generate("return json", {
      structured: { schema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } },
    });
    // Both lines take the tool route (decision 99): the SDK emits stopReason="max-tokens" -> kept="truncated".
    assert.equal(structuredPartial.kept, "truncated");
    assert.equal(structuredPartial.value, partial);
    assert.equal("structured" in structuredPartial, false);

    partial = "";
    await assert.rejects(generate("empty truncation"), { code: "model_provider.output_truncated", text_key: "common.error.model-output-truncated" },
      `${format}: empty truncation is the output limit`);
  }
});

test("P1-03: MODEL_OUTPUT_TRUNCATED failure event preserves paid partial text instead of discarding it", async () => {
  let emitPartial = true;
  const ref = { kind: "run", id: "trunc-run", revision: 1 };
  const runtime = {
    sessions: {
      create: async () => ({
        ref: { id: "trunc-session" },
        startRun: async () => ({
          ref,
          cancel: async () => {},
          subscribe(emit: (event: { type: string; text?: string; error?: { code: string; message: string } }) => void) {
            if (emitPartial) emit({ type: "text-delta", text: "已经生成的付费正文" });
            emit({ type: "failed", error: { code: "MODEL_OUTPUT_TRUNCATED", message: "max continuations reached" } });
            return () => {};
          },
        }),
        archive: async () => {},
      }),
    },
  };
  const inference = createPrologueInference(runtime as never, async () => ({ ref: "test" as never, assertCurrent: async () => {} }), (_guard, work) => work());
  try {
    const generate = hostTextGeneration({
      resolveInference: async () => inference,
      env: {
        MOLIS_WORK_TEXT_API_KEY: "fixture-key",
        MOLIS_WORK_TEXT_API_FORMAT: "openai-chat-completions",
        MOLIS_WORK_TEXT_BASE_URL: "https://model.example/v1",
        MOLIS_WORK_TEXT_MODEL: "fixture",
      },
    })!;
    const preserved = await generate("write long");
    assert.equal(preserved.kept, "truncated");
    assert.equal(preserved.value, "已经生成的付费正文");

    emitPartial = false;
    await assert.rejects(generate("write long"), { code: "model_provider.output_truncated", text_key: "common.error.model-output-truncated" });
  } finally {
    await inference.close();
  }
});

test("reply language cannot move an identical saved instruction across the inline budget", async t => {
  const home = await mkdtemp(join(tmpdir(), "language-at-budget-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const key = `${ASSISTANT_WORK_TITLE.owner_id}/${ASSISTANT_WORK_TITLE.prompt_id}`;
  const register = homePrompts(home), tail = "END_OF_PERSONAL_TITLE_RULE";
  const languages = WORKBENCH_LANGUAGES.languages.map(({ tag }) => ({ locale: tag, line: replyLanguageLine(replyLanguage(tag).name) }));
  const room = DEFAULT_ASSISTANT_BUDGETS.instructionChars - Math.min(...languages.map(({ line }) => line.length)) - 2;
  const prefix = "a".repeat(room - tail.length);
  register.save(key, prefix + tail, allowedEditor("web-user"));
  const requests: { system: string; messages: string; readers: string[] }[] = [];
  const endpoint = await loopbackModel(t, async (_url, request) => {
    const body = JSON.parse(request.body);
    const system = typeof body.system === "string" ? body.system : body.system.map((part: { text: string }) => part.text).join("\n");
    const readers = (body.tools ?? []).map((tool: { name: string }) => tool.name);
    const messages = JSON.stringify(body.messages);
    requests.push({ system, messages, readers });
    if (readers.includes("read-role-prompt") && !messages.includes(tail)) {
      return cogniaScriptedResponse({ name: "read-role-prompt", input: { prompt: key, offset: prefix.length, characters: tail.length } });
    }
    return cogniaScriptedResponse(undefined, "Summary");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    storageRoot: join(home, "runtime"), app: { appId: "io.molis.language-budget.test", appVersion: "1.0.0" },
    modelConfiguration: async () => { throw new Error("unused"); } });
  t.after(() => adapter.close());
  const generate = hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference, env: {
    MOLIS_WORK_TEXT_API_KEY: "fixture", MOLIS_WORK_TEXT_BASE_URL: new URL(endpoint).origin, MOLIS_WORK_TEXT_MODEL: "fixture",
  } })!;
  const prefixes = new Set<string>(), suffixes = new Set<string>();
  for (const { locale, line: language } of languages) {
    assert.ok(language.length <= REPLY_LANGUAGE.body.length, `${locale} exceeds the shared character reserve`);
    const start = requests.length;
    const prepared = preparePrompt(home, { ...ASSISTANT_WORK_TITLE, locale, data: "My task" });
    await generate(prepared.user, promptRequest(prepared));
    const pair = requests.slice(start);
    assert.deepEqual(pair.map(r => r.readers), [["read-role-prompt"], ["read-role-prompt"]], locale);
    assert.ok(pair[1]!.messages.includes(tail), locale);
    for (const { system } of pair) {
      // The reply language closes Work's own instructions; the SDK's dynamic context (its clock line) may follow it, the same for every language.
      assert.ok(!system.includes(tail), locale);
      const [before, after] = system.split(language);
      assert.equal(system.split(language).length, 2, locale);
      prefixes.add(before!); suffixes.add(after!);
    }
  }
  assert.equal(prefixes.size, 1);
  assert.equal(suffixes.size, 1, "only the reply language differs between languages");
  assert.equal(register.uses(key).length, languages.length);
});

test("BL-1002 one structured request keeps a long saved instruction separate from a document through the last reader turn", async t => {
  const home = await mkdtemp(join(tmpdir(), "one-shot-instructions-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const key = `${ASSISTANT_WORK_TITLE.owner_id}/${ASSISTANT_WORK_TITLE.prompt_id}`;
  const prefix = "🪁 単発の指示\r\n".repeat(12_000), last = "END_OF_INSTRUCTION_127";
  const document = "END_OF_DOCUMENT_127", register = homePrompts(home);
  register.save(key, prefix + last, allowedEditor("web-user"));
  const data = fencedMaterials({ source: "picked", material_id: "source" }, "TEST_127");
  const prepare = () => preparePrompt(home, { ...ASSISTANT_WORK_TITLE, locale: "ja", data, material_notice_offsets: [0] });
  const preview = prepare();
  assert.equal(preview.system, `${prefix}${last}\n\n${replyLanguageLine("日本語")}`);
  assert.equal(register.uses(key).length, 0);
  const instructionUses: number[] = [];
  const requests: { system: string; messages: string; tools: string[] }[] = [];
  const endpoint = await loopbackModel(t, async (_url, request) => {
    const body = JSON.parse(request.body);
    const system = typeof body.system === "string" ? body.system : body.system.map((part: { text: string }) => part.text).join("\n");
    instructionUses.push(register.uses(key).length);
    requests.push({ system, messages: JSON.stringify(body.messages), tools: body.tools.map((tool: { name: string }) => tool.name).sort() });
    if (requests.length === 1) return cogniaScriptedResponse({ name: "read-role-prompt", input: { prompt: key, offset: prefix.length, characters: 200 } });
    if (requests.length === 2) return cogniaScriptedResponse({ name: "read_text_material", input: { material_id: "source", page_size: 200 } });
    return cogniaScriptedResponse(undefined, '{"ok":true}');
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    storageRoot: join(home, "runtime"), app: { appId: "io.molis.single-read.test", appVersion: "1.0.0" },
    modelConfiguration: async () => { throw new Error("unused"); } });
  try {
    const generate = hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference, env: {
      MOLIS_WORK_TEXT_API_KEY: "fixture", MOLIS_WORK_TEXT_BASE_URL: new URL(endpoint).origin, MOLIS_WORK_TEXT_MODEL: "fixture",
    } })!;
    const original = prepare();
    const reply = await generate(original.user, promptRequest(original, {
      text_materials: [{ material_id: "source", title: "Document", text: document, delivery: "on-demand" }],
      structured: { schema: { type: "object" } },
    }));
    assert.deepEqual(reply.structured, { ok: true });
    assert.equal(requests.length, 3);
    for (const { system, tools } of requests) {
      assert.deepEqual(tools, ["read-role-prompt", "read_text_material"]);
      assert.ok(system.includes(key) && system.includes(READ_MATERIALS.body));
      assert.equal(system.split(replyLanguageLine("日本語")).length, 2);
      const after = system.split(replyLanguageLine("日本語"))[1]!;
      assert.ok(!after.includes(key) && !after.includes(READ_MATERIALS.body), "the reply language closes Work's own instructions");
      assert.ok(!system.includes(last) && !system.includes(document) && !system.includes("TEST_127"));
    }
    assert.ok(!requests[0]!.messages.includes(last) && !requests[0]!.messages.includes(document));
    assert.ok(requests[1]!.messages.includes(last) && !requests[1]!.messages.includes(document));
    assert.ok(requests[2]!.messages.includes(document));
    assert.deepEqual(instructionUses, [0, 1, 1], "charge a real instruction page once, only when sent");
    const call = register.uses(key);
    assert.equal(call.length, 1);
    assert.ok(call[0]!.user_revision);
    for (const clause of [READ_MATERIALS, ROLE_POINTER, MATERIALS_NOTICE, REPLY_LANGUAGE]) {
      const records = register.uses(`${clause.owner_id}/${clause.prompt_id}`);
      assert.deepEqual(records.map(entry => entry.call_id), [call[0]!.call_id]);
      assert.ok(!JSON.stringify(records).includes(document));
    }
  } finally { await adapter.close(); }
});

test("BL-1002 a multibyte document reaches the last sentence by the model's own cursors within the existing turn budget", async t => {
  const home = await mkdtemp(join(tmpdir(), "reader-cjk-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const material = { material_id: "review", title: "原始资料", delivery: "on-demand" as const,
    text: "持续核对原文".repeat(30_001) + "\r\n最後の一行🌱" };
  const budgets = { ...DEFAULT_ASSISTANT_BUDGETS, untrustedChars: 18_500, observationBytes: 50 * 1024 };
  const pages: string[] = [];
  const endpoint = await loopbackModel(t, async (_url, request) => {
    const body = JSON.parse(request.body);
    const reader = body.tools.find((tool: { name: string }) => tool.name === "read_text_material");
    assert.ok(reader);
    assert.equal(reader.input_schema.properties.page_size.maximum, budgets.untrustedChars);
    const result = body.messages.at(-1)?.content;
    const block = Array.isArray(result) && result.find(part => part.type === "tool_result");
    let cursor: string | undefined;
    if (block) {
      const raw = typeof block.content === "string" ? block.content : block.content[0].text;
      assert.ok(Buffer.byteLength(raw) <= budgets.observationBytes && raw.length <= budgets.untrustedChars);
      const page = JSON.parse(raw);
      pages.push(page.text);
      if (page.next_cursor === null) return cogniaScriptedResponse(undefined, JSON.stringify({ last: page.text.split("\n").at(-1) }));
      cursor = page.next_cursor;
    } else assert.equal(pages.length, 0, "a requested page must arrive as a tool result");
    return cogniaScriptedResponse({ name: reader.name, input: { material_id: material.material_id, page_size: reader.input_schema.properties.page_size.maximum, ...(cursor && { cursor }) } });
  });
  // Select a model whose stated window can hold this transcript. The SDK's default window cannot.
  await seedConfiguredModels(home, [{ provider_id: "test", model_id: "fixture", context_tokens: 1_000_000 }], new URL(endpoint).origin);
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, budgets,
    storageRoot: join(home, "runtime"), app: { appId: "io.molis.cjk-pages", appVersion: "1.0.0" },
    modelConfiguration: async () => { throw new Error("unused"); } });
  try {
    const generate = hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference })!;
    const request = preparePrompt(home, { ...ASSISTANT_WORK_TITLE, data: JSON.stringify({ material_id: material.material_id }) });
    const reply = await generate(request.user, promptRequest(request, { text_materials: [material], structured: { schema: { type: "object" } } }));
    assert.deepEqual(reply.structured, { last: "最後の一行🌱" });
    assert.ok(pages.length > 1 && pages.length < budgets.childTurns);
    assert.equal(pages.join(""), material.text);
  } finally { await adapter.close(); }
});

test("a bad material cursor lets the model restart on the same source without leaking the diagnostic or spending the page early", async t => {
  const home = await mkdtemp(join(tmpdir(), "notice-retry-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const register = homePrompts(home), errorKey = "system:agent-host/tool.read-material.cursor";
  const evidence = fencedMaterialText({ source: "mail", body: "SELECTED_ORIGINAL_87 唯一の末尾" });
  const samples: { correction: number; evidence: number; last: string }[] = [];
  const endpoint = await loopbackModel(t, async (_url, request) => {
    const body = JSON.parse(request.body);
    samples.push({ correction: register.uses(errorKey).length,
      evidence: register.uses(`${MATERIALS_NOTICE.owner_id}/${MATERIALS_NOTICE.prompt_id}`).length,
      last: JSON.stringify(body.messages.at(-1)) });
    if (samples.length > 2) return cogniaScriptedResponse(undefined, "Read.");
    return cogniaScriptedResponse({ name: "read_text_material",
      input: { material_id: "picked", page_size: 1000, ...(samples.length === 1 ? { cursor: "stale-position" } : {}) } });
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    storageRoot: join(home, "runtime"), app: { appId: "io.molis.material-retry", appVersion: "1.0.0" },
    modelConfiguration: async () => { throw new Error("unused"); } });
  try {
    const generate = hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference, env: {
      MOLIS_WORK_TEXT_API_KEY: "fixture", MOLIS_WORK_TEXT_BASE_URL: new URL(endpoint).origin, MOLIS_WORK_TEXT_MODEL: "fixture",
    } })!;
    const prepared = preparePrompt(home, { ...ASSISTANT_WORK_TITLE, locale: "en", data: "Use the attachment." });
    const result = await generate(prepared.user, promptRequest(prepared, { text_materials: [
      { material_id: "picked", title: "Original", ...evidence, delivery: "on-demand" },
    ] }));
    assert.equal(result.value, "Read.");
    assert.deepEqual(samples.map(s => s.last.includes("SELECTED_ORIGINAL_87")), [false, false, true]);
    assert.doesNotMatch(samples[1]!.last, /翻页位置|重新读取/);
    assert.match(samples[1]!.last, /cursor/i);
    assert.deepEqual(samples.map(s => [s.correction, s.evidence]), [[0, 0], [1, 0], [1, 1]]);
    assert.ok(samples[1]!.last.includes(register.inForce("system:agent-host", "tool.read-material.cursor").body));
    assert.deepEqual(register.uses(errorKey).map(row => row.call_id), register.uses(prepared.use.key).map(row => row.call_id));
    assert.doesNotMatch(JSON.stringify(register.uses(errorKey)), /SELECTED_ORIGINAL_87|stale-position/);
  } finally { await adapter.close(); }
});

test("material paging respects live authority, cancellation and the encoded budget even with escapes or a budget too small for one page", async () => {
  const material = { material_id: "one", delivery: "on-demand" as const, title: "private title", text: '🌱\n\\\t"'.repeat(500) };
  const budgets = { ...DEFAULT_ASSISTANT_BUDGETS, observationBytes: 500 };
  let allowed = true;
  const ranges: [string, number, number][] = [];
  const make = (bytes: number, session = "current") => inferenceMaterialReader([material], async () => { if (!allowed) throw new Error("revoked"); },
    1000, { ...budgets, observationBytes: bytes }, session, undefined, (...range) => ranges.push(range));
  const reader = make(budgets.observationBytes);
  const read = (tool: typeof reader, cursor?: string, signal?: AbortSignal, session = "current") => Promise.resolve(tool.run({
    registration: tool.registration, origin: { session }, args: { material_id: material.material_id, page_size: 10_000, cursor }, signal,
  })) as Promise<string>;
  const raw = await read(reader);
  assert.ok(Buffer.byteLength(raw) <= budgets.observationBytes);
  const { text, next_cursor } = JSON.parse(raw);
  assert.ok(next_cursor && text && material.text.startsWith(text));
  assert.deepEqual(ranges, [[material.material_id, 0, text.length]], "only the chosen page, never a sizing attempt");
  // A one-shot caller's explicit reply limit also applies to the reader, even below the default output reserve.
  const narrow = (output: number) => inferenceMaterialReader([material], async () => {}, 1000, budgets, "current", 800, undefined, undefined, output);
  const first = JSON.parse(await read(narrow(100)));
  assert.ok(first.text && material.text.startsWith(first.text) && first.next_cursor);
  assert.throws(() => narrow(800), { code: "CONTEXT_BUDGET_EXCEEDED" });
  await assert.rejects(read(make(2)), /budget/);
  await assert.rejects(read(reader, undefined, undefined, "other"), /session/);
  await assert.rejects(read(make(budgets.observationBytes, "other"), next_cursor, undefined, "other"), { code: "actions.input_invalid" });
  await assert.rejects(read(reader, next_cursor, AbortSignal.abort()), { name: "AbortError" });
  allowed = false;
  await assert.rejects(read(reader, next_cursor), /revoked/);
  assert.equal(ranges.length, 1);
});

test("a smaller provider window gets one retry with separate readers for the long instruction and input, retaining existing attachments", async t => {
  const home = await mkdtemp(join(tmpdir(), "inference-smaller-window-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const register = homePrompts(home), key = `${ASSISTANT_WORK_TITLE.owner_id}/${ASSISTANT_WORK_TITLE.prompt_id}`;
  const rule = "Write a title using only the supplied material. ".repeat(8) + "RULE_END";
  register.save(key, rule, allowedEditor("web-user"));
  const data = "入力と原文のまま。".repeat(1_000) + "DATA_END";
  const prepared = preparePrompt(home, { ...ASSISTANT_WORK_TITLE, data, locale: "en" });
  const calls: string[] = [];
  let originalId: string | undefined;
  let overflowAfterRead = false;
  const endpoint = await loopbackModel(t, async (_url, request) => {
    calls.push(request.body);
    if (overflowAfterRead && calls.length === 1) return cogniaScriptedResponse({ name: "read_text_material", input: { material_id: "existing", page_size: 200 } });
    if (overflowAfterRead || calls.length === 1) return Response.json({ error: { message: "The request exceeds the maximum context length." } }, { status: 400 });
    if (calls.length === 2) {
      const body = JSON.parse(request.body);
      const content = body.messages.at(-1).content;
      originalId = JSON.parse(typeof content === "string" ? content : content[0].text).material_id;
      return cogniaScriptedResponse({ name: "read_text_material", input: { material_id: originalId, page_size: 18_000 } });
    }
    if (calls.length === 3) return cogniaScriptedResponse({ name: "read-role-prompt", input: { prompt: key, offset: 0, characters: 1_000 } });
    if (calls.length === 4) return cogniaScriptedResponse({ name: "read_text_material", input: { material_id: "existing", page_size: 200 } });
    return cogniaScriptedResponse(undefined, "Read both documents");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    storageRoot: join(home, "runtime"), app: { appId: "io.molis.small-window", appVersion: "1.0.0" },
    modelConfiguration: async () => { throw new Error("unused"); } });
  try {
    const generate = hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference, env: {
      MOLIS_WORK_TEXT_API_KEY: "fixture", MOLIS_WORK_TEXT_BASE_URL: new URL(endpoint).origin, MOLIS_WORK_TEXT_MODEL: "fixture",
    } })!;
    const result = await generate(prepared.user, promptRequest(prepared, {
      text_materials: [{ material_id: "existing", title: "Earlier attachment", text: "ATTACHMENT_END", delivery: "on-demand" }],
    }));
    assert.equal(result.value, "Read both documents");
    assert.equal(calls.length, 5);
    assert.ok(originalId && originalId !== "existing");
    assert.ok(calls[0]!.includes("DATA_END") && calls[0]!.includes("RULE_END"));
    assert.ok(!calls[1]!.includes("DATA_END") && !calls[1]!.includes("RULE_END"));
    assert.ok(calls[2]!.includes(data) && calls[3]!.includes(rule) && calls[4]!.includes("ATTACHMENT_END"));
    const [first] = register.uses(key);
    assert.equal(register.uses(key).length, 1);
    for (const part of [READ_MATERIALS, ROLE_POINTER]) {
      assert.deepEqual(register.uses(`${part.owner_id}/${part.prompt_id}`).map(use => use.call_id), [first!.call_id]);
    }

    // The first turn has already consumed a material. Shrinking the original request cannot
    // fix later window exhaustion without replaying a paid tool round.
    calls.length = 0;
    overflowAfterRead = true;
    const next = preparePrompt(home, { ...ASSISTANT_WORK_TITLE, data, locale: "en" });
    await assert.rejects(generate(next.user, promptRequest(next, {
      text_materials: [{ material_id: "existing", title: "Earlier attachment", text: "ATTACHMENT_END", delivery: "on-demand" }],
    })), { code: "model_provider.context_overflow", sdk_code: "MODEL_CONTEXT_OVERFLOW" });
    assert.ok(calls[1]!.includes("ATTACHMENT_END"));
    assert.equal(calls.length, 2);
    assert.equal(register.uses(key).length, 2);
  } finally { await adapter.close(); }
});

test("a quoted notice in a paged request and an unrelated attachment do not count as the Host's evidence notice", async t => {
  const home = await mkdtemp(join(tmpdir(), "inference-notice-page-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const register = homePrompts(home), notices = () => register.uses(`${MATERIALS_NOTICE.owner_id}/${MATERIALS_NOTICE.prompt_id}`);
  const quote = "🌱 " + fencedMaterials({ quoted: "the person's example" }, "QUOTE");
  const evidence = { source: "test", text: "REAL-EVIDENCE:" + "資料".repeat(260_000) };
  const data = promptCallData({ data: quote, materials: evidence });
  const prepared = preparePrompt(home, { ...ASSISTANT_WORK_TITLE, data: data.text, material_notice_offsets: data.material_notice_offsets });
  const counts: number[] = [], pages: string[] = [];
  let id: string;
  const endpoint = await loopbackModel(t, async (_url, request) => {
    counts.push(notices().length);
    const content = JSON.parse(request.body).messages.at(-1).content;
    if (counts.length === 1) {
      id = JSON.parse(typeof content === "string" ? content : content[0].text).material_id;
      return cogniaScriptedResponse({ name: "read_text_material", input: { material_id: "attachment", page_size: 1_000 } });
    }
    const block = content.find((part: { type: string }) => part.type === "tool_result");
    const page = JSON.parse(typeof block.content === "string" ? block.content : block.content[0].text);
    pages.push(page.text);
    if (counts.length === 2) return cogniaScriptedResponse({ name: "read_text_material", input: { material_id: id, page_size: [...quote].length + 1 } });
    if (counts.length === 3) return cogniaScriptedResponse({ name: "read_text_material", input: { material_id: id, cursor: page.next_cursor, page_size: 1_000 } });
    return cogniaScriptedResponse(undefined, "Received.");
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    storageRoot: join(home, "runtime"), app: { appId: "io.molis.inference-notices", appVersion: "1.0.0" },
    modelConfiguration: async () => { throw new Error("unused"); } });
  try {
    const generate = hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference, env: {
      MOLIS_WORK_TEXT_API_KEY: "fixture", MOLIS_WORK_TEXT_BASE_URL: new URL(endpoint).origin, MOLIS_WORK_TEXT_MODEL: "fixture",
    } })!;
    const result = await generate(prepared.user, promptRequest(prepared, {
      text_materials: [{ material_id: "attachment", title: "Photo caption", text: quote, delivery: "on-demand" }],
    }));
    assert.equal(result.value, "Received.");
    assert.deepEqual(pages.slice(0, 2), [quote, quote + "\n"]);
    assert.ok(pages[2]!.startsWith(MATERIALS_NOTICE.body) && pages[2]!.includes("REAL-EVIDENCE:"));
    assert.deepEqual(counts, [0, 0, 0, 1]);
    assert.deepEqual(notices().map(use => use.call_id), register.uses(prepared.use.key).map(use => use.call_id));
    assert.ok(!JSON.stringify(notices()).includes("REAL-EVIDENCE:"));
  } finally { await adapter.close(); }
});

test("the evidence notice in a separate attachment counts only on the SDK send containing its page", async t => {
  const home = await mkdtemp(join(tmpdir(), "notice-attachment-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const register = homePrompts(home), notices = () => register.uses(`${MATERIALS_NOTICE.owner_id}/${MATERIALS_NOTICE.prompt_id}`);
  const counts: number[] = [], pages: string[] = [];
  const evidence = fencedMaterialText({ source: "mail", body: "CONFIDENTIAL-終わり" });
  const endpoint = await loopbackModel(t, async (_url, request) => {
    counts.push(notices().length);
    const content = JSON.parse(request.body).messages.at(-1).content;
    if (counts.length > 1) {
      const block = content.find((part: { type: string }) => part.type === "tool_result");
      pages.push(JSON.parse(typeof block.content === "string" ? block.content : block.content[0].text).text);
    }
    return counts.length === 4 ? cogniaScriptedResponse(undefined, "Done.")
      : cogniaScriptedResponse({ name: "read_text_material", input: { material_id: counts.length === 1 ? "quote" : "source", page_size: 1000 } });
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    storageRoot: join(home, "runtime"), app: { appId: "io.molis.attachment-notice", appVersion: "1.0.0" },
    modelConfiguration: async () => { throw new Error("unused"); } });
  try {
    const generate = hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference, env: {
      MOLIS_WORK_TEXT_API_KEY: "fixture", MOLIS_WORK_TEXT_BASE_URL: new URL(endpoint).origin, MOLIS_WORK_TEXT_MODEL: "fixture",
    } })!;
    const prepared = preparePrompt(home, { ...ASSISTANT_WORK_TITLE, data: "Compare the two attachments." });
    const result = await generate(prepared.user, promptRequest(prepared, { text_materials: [
      { material_id: "quote", title: "Quoted words", text: evidence.text, delivery: "on-demand" },
      { material_id: "source", title: "Original email", ...evidence, delivery: "on-demand" },
    ] }));
    assert.equal(result.value, "Done.");
    assert.deepEqual(pages, [evidence.text, evidence.text, evidence.text]);
    assert.deepEqual(counts, [0, 0, 1, 1]);
    assert.deepEqual(notices().map(row => row.call_id), register.uses(prepared.use.key).map(row => row.call_id));
    assert.ok(!JSON.stringify(notices()).includes("CONFIDENTIAL"));
  } finally { await adapter.close(); }
});
