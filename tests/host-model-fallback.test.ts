// 104-1a: a single call that names no model goes on to the person's confirmed backup only after a passing failure of the default,
// every request actually sent is its own receipt, and the answer is checked against the model that gave it. Driven through the
// production entry (`hostTextGeneration` → agent-host → Prologue) against two local model servers.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MODEL_FALLBACK_SETTING } from "@molis-ai/molis-work-contracts/services/models";
import { keepModelSetting } from "./fixtures/model-settings.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { createPrologueNodeAdapter, reportedPromptTotal } from "@molis-ai/molis-work-service-agent-host";
import { hostTextGeneration, type HostTextReceipt } from "@molis-ai/molis-work-service-models";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cachedAnswer } from "./fixtures/cached-model-answer.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

type Reply = (response: ServerResponse) => void;
const answer = (text: string): Reply => response => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(`data: ${JSON.stringify({ model: "served", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n` +
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 1 } })}\n\ndata: [DONE]\n\n`);
};
const status = (code: number, retryAfterSeconds = 0): Reply => response => {
  response.writeHead(code, { "content-type": "application/json", "retry-after": String(retryAfterSeconds) });
  response.end(JSON.stringify({ error: { message: `status ${code}` } }));
};

/** A local model server that records each request's key and the tools it offered, and answers as told. */
async function modelServer(t: TestContext, reply: () => Reply) {
  const keys: (string | undefined)[] = [], tools: string[][] = [], bodies: Record<string, unknown>[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    keys.push(request.headers.authorization);
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(chunk)).on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { tools?: { function?: { name?: string } }[] };
      bodies.push(body);
      tools.push((body.tools ?? []).map(tool => tool.function?.name ?? ""));
      reply()(response);
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  const address = server.address(); assert.ok(address && typeof address !== "string");
  return { keys, tools, bodies, origin: `http://127.0.0.1:${address.port}`, endpoint: `http://127.0.0.1:${address.port}/v1` };
}

/** A Home whose default text model is `a-primary` at one server and whose other model `b-backup` sits at another. */
async function twoModels(t: TestContext, primaryReply: () => Reply, backupReply: () => Reply = () => answer("from backup")) {
  const home = await mkdtemp(join(tmpdir(), "host-model-fallback-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const primary = await modelServer(t, primaryReply), backup = await modelServer(t, backupReply);
  const seed = (provider_id: string, display_name: string, endpoint: string) => seedConfiguredModels(home,
    [{ provider_id, model_id: "m", display_name }], endpoint, withMolisWorkProjectCatalog);
  await seed("a-primary", "A primary", primary.endpoint);
  // Written the way a person might type it, not the way Prologue reports a send's endpoint (scheme, host and path only).
  await seed("b-backup", "B backup", backup.endpoint.replace("http://", "HTTP://"));
  await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
    for (const id of ["a-primary", "b-backup"]) {
      const provider = catalog.models.get(id)!;
      catalog.models.upsert({ ...provider, api_format: "openai-chat-completions" });
    }
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId: "io.molis.fallback.test", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"), modelConfiguration: async () => { throw new Error("unused"); } });
  t.after(() => adapter.close());
  const confirm = (origin: string) => {
    keepModelSetting(home, MODEL_FALLBACK_SETTING, { provider_id: "b-backup", model_id: "m", confirmed_origin: origin });
  };
  const generate = (selection?: { provider_id: string; model_id: string }) =>
    hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference, ...(selection ? { selection } : {}) })!;
  const moveBackup = (base_url: string) => withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
    catalog.models.upsert({ ...catalog.models.get("b-backup")!, base_url });
  });
  const clearBackup = () => {
    keepModelSetting(home, MODEL_FALLBACK_SETTING, {});
  };
  const setModel = (id: string, fields: { vision?: boolean; context_tokens?: number; max_output_tokens?: number; thinking_off?: boolean }) =>
    withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
      const provider = catalog.models.get(id)!;
      catalog.models.upsert({ ...provider, models: provider.models.map(model => ({ ...model, ...fields })) });
    });
  return { home, primary, backup, confirm, generate, moveBackup, clearBackup, setModel };
}

test("a call that names no model goes on to the confirmed backup once the default keeps throttling; each request is its own receipt", { timeout: 30_000 }, async t => {
  const models = await twoModels(t, () => status(429));
  models.confirm(models.backup.origin);
  const result = await models.generate()("say hello");
  assert.equal(result.value, "from backup");
  // Retried on the default under the Runtime's policy, then one switch: every send is a request the servers saw.
  assert.deepEqual(result.attempts.map(attempt => [attempt.kind, attempt.outcome]),
    [["first", "failed"], ["retry", "failed"], ["retry", "failed"], ["fallback", "completed"]]);
  assert.equal(models.primary.keys.length, 3);
  assert.equal(models.backup.keys.length, 1);
  assert.deepEqual(result.attempts.slice(0, 3).map(attempt => attempt.outcome === "failed" && attempt.failure.status), [429, 429, 429]);
  assert.equal(new Set(result.attempts.map(attempt => attempt.callId)).size, 4, "one handle per request");
  assert.notEqual(models.backup.keys[0], models.primary.keys[0], "the backup is sent its own key, never the default's");
  result.validateResult();
  // The answer rests on the backup: its connection moved since, so the answer is not committed.
  await models.moveBackup("http://127.0.0.1:9/v1");
  assert.throws(() => result.validateResult(), { code: "actions.configuration_changed" });
});

test("thinking off reaches a marked model on every try and in both ways a call is sent, and never the backup", { timeout: 30_000 }, async t => {
  let busy = false;
  const models = await twoModels(t, () => busy ? status(429) : answer("from default"));
  const thinkingOf = (bodies: Record<string, unknown>[]) => bodies.splice(0).map(body => body.thinking);
  await models.generate()("say hello");
  assert.deepEqual(thinkingOf(models.primary.bodies), [undefined], "an unmarked model is sent no field");
  await models.setModel("a-primary", { thinking_off: true });
  await models.generate()("say hello");
  await models.generate()("pick one", { structured: { schema: { type: "object", properties: { choice: { type: "string" } }, required: ["choice"] } } });
  await models.generate()("summarize", { text_materials: [{ material_id: "note-1", title: "Note", text: "Read me.", delivery: "on-demand" }] });
  assert.deepEqual(thinkingOf(models.primary.bodies), [{ type: "disabled" }, { type: "disabled" }, { type: "disabled" }]);
  const structured = { schema: { type: "object", properties: { choice: { type: "string" } }, required: ["choice"] } } as const, asked = () => models.primary.bodies.splice(0).map(body => [body.thinking, body.tool_choice]);
  await models.generate()("pick one", { structured });
  await models.generate()("compare these", { structured, mayThink: true });
  assert.deepEqual(asked(), [[{ type: "disabled" }, "required"], [undefined, "auto"]], "a question that is to be thought over leaves it to the model, which then cannot be made to call a tool");
  busy = true;
  models.confirm(models.backup.origin);
  assert.equal((await models.generate()("say hello")).value, "from backup");
  assert.deepEqual(thinkingOf(models.primary.bodies), [{ type: "disabled" }, { type: "disabled" }, { type: "disabled" }]);
  assert.deepEqual(thinkingOf(models.backup.bodies), [undefined]);
  busy = false;
  await withMolisWorkProjectCatalog({ homeDirectory: models.home }, catalog => {
    catalog.models.upsert({ ...catalog.models.get("a-primary")!, thinking: "adaptive" });
  });
  await models.generate()("say hello");
  assert.deepEqual(thinkingOf(models.primary.bodies), [undefined], "turned on, the model is not told to stop");
  await models.generate()("pick one", { structured });
  assert.deepEqual(asked(), [[undefined, "auto"]]);
});

test("the backup keeps its own prompt cache basis when it speaks a different protocol", async t => {
  const models = await twoModels(t, () => status(429, 2_200_000), () => cachedAnswer("from backup"));
  await withMolisWorkProjectCatalog({ homeDirectory: models.home }, catalog => {
    catalog.models.upsert({ ...catalog.models.get("b-backup")!, api_format: "anthropic-messages" });
  });
  models.confirm(models.backup.origin);
  const receipts: HostTextReceipt[] = [];
  const result = await models.generate()("say hello", { onReceipt: receipt => receipts.push(receipt) });
  assert.equal(result.value, "from backup");
  assert.equal(result.attempts.at(-1)!.kind, "fallback");
  assert.equal(result.prompt_includes_cache, false);
  assert.equal(receipts.at(-1)?.protocol, "anthropic-compatible");
  assert.equal(receipts.at(-1)?.prompt_includes_cache, false);
  // The default includes the cache in its input, but the backup reports input, reads and writes separately.
  assert.equal(reportedPromptTotal(result.usage.slice(-1), result.prompt_includes_cache!), 30 + 8 + 2);
  assert.equal(reportedPromptTotal([result.attempts.at(-1)!.usage], true), 30 + 8 + 2);
});

test("cross-protocol Anthropic primary -> OpenAI backup reports OpenAI protocol and cache basis on receipt and result", async t => {
  const anthropicThrottle: Reply = response => {
    response.writeHead(429, { "content-type": "application/json", "retry-after": "2200000" });
    response.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "throttled" } }));
  };
  const models = await twoModels(t, () => anthropicThrottle, () => answer("from openai backup"));
  await withMolisWorkProjectCatalog({ homeDirectory: models.home }, catalog => {
    catalog.models.upsert({ ...catalog.models.get("a-primary")!, api_format: "anthropic-messages" });
  });
  models.confirm(models.backup.origin);
  const receipts: HostTextReceipt[] = [];
  const result = await models.generate()("say hello", { onReceipt: receipt => receipts.push(receipt) });
  assert.equal(result.value, "from openai backup");
  assert.equal(result.attempts.at(-1)?.kind, "fallback");
  assert.equal(result.prompt_includes_cache, true);
  assert.equal(receipts.at(-1)?.protocol, "openai-compatible");
  assert.equal(receipts.at(-1)?.prompt_includes_cache, true);
});

test("same-provider primary/fallback (shared credential_ref) and keyless fallback isolate role credentials and validate the answering model", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "host-model-fallback-shared-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const seenModels: string[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(chunk)).on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { model?: string };
      seenModels.push(body.model ?? "");
      if (body.model === "m-primary") status(429, 2_200_000)(response);
      else answer("from shared backup")(response);
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); return new Promise<void>(resolve => server.close(() => resolve())); });
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`, endpoint = `${origin}/v1`;
  await seedConfiguredModels(home, [{ provider_id: "shared", model_id: "m-primary", display_name: "Shared" }], endpoint, withMolisWorkProjectCatalog);
  await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
    const provider = catalog.models.get("shared")!;
    catalog.models.upsert({ ...provider, api_format: "openai-chat-completions", models: [
      { model_id: "m-primary", enabled: true }, { model_id: "m-backup", enabled: true },
    ] });
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId: "io.molis.fallback.shared", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"), modelConfiguration: async () => { throw new Error("unused"); } });
  t.after(() => adapter.close());
  keepModelSetting(home, MODEL_FALLBACK_SETTING, { provider_id: "shared", model_id: "m-backup", confirmed_origin: origin });
  const result = await hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference })!("hello");
  assert.equal(result.value, "from shared backup");
  assert.deepEqual(seenModels, ["m-primary", "m-backup"]);
  assert.deepEqual(result.attempts.map(attempt => attempt.target), ["primary", "fallback"]);
  result.validateResult();
  await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
    const provider = catalog.models.get("shared")!;
    catalog.models.upsert({ ...provider, models: [{ model_id: "m-primary", enabled: true }, { model_id: "m-backup", enabled: false }] });
  });
  assert.throws(() => result.validateResult(), { code: "actions.configuration_changed" });

  // Dual keyless (auth_mode: "none") fallback shares empty credential_ref without colliding or failing lookup.
  await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
    const provider = catalog.models.get("shared")!;
    catalog.models.upsert({ ...provider, auth_mode: "none", models: [
      { model_id: "m-primary", enabled: true }, { model_id: "m-backup", enabled: true },
    ] });
  });
  seenModels.length = 0;
  const keyless = await hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference })!("hello keyless");
  assert.equal(keyless.value, "from shared backup");
  assert.deepEqual(seenModels, ["m-primary", "m-backup"]);
  assert.deepEqual(keyless.attempts.map(attempt => attempt.target), ["primary", "fallback"]);
});

test("prologue-inference isolates same-endpoint backup checks from primary and queues duplicate backup target keys", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "prologue-backup-isolation-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const healthyServer = await modelServer(t, () => answer("from healthy primary"));
  const throttleServer = await modelServer(t, () => status(429, 2_200_000));
  const sharedBackup = await modelServer(t, () => answer("from backup 2"));
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    app: { appId: "io.molis.backup.isolation", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"), modelConfiguration: async () => { throw new Error("unused"); } });
  t.after(() => adapter.close());
  const keys = new Map([
    ["cred-primary", "KEY_PRIMARY"],
    ["cred-b1", "KEY_BACKUP_1_REVOKED"],
    ["cred-b2", "KEY_BACKUP_2_OK"],
  ]);
  const resolveCredential = (ref: string) => keys.get(ref) ?? null;

  // Scene A: healthy primary shares endpoint+model with revoked backup #1 — backup #1's check must never run on attempt.kind === "first".
  let sceneABackupChecked = 0;
  const sceneA = await adapter.inference.completeTextResult({
    protocol: "openai-compatible", endpoint: `${healthyServer.endpoint}/chat/completions`, model: "m", prompt: "hi",
    credential_ref: "cred-primary", resolveCredential,
    fallback: [{
      protocol: "openai-compatible", endpoint: `${healthyServer.endpoint}/chat/completions`, model: "m", credential_ref: "cred-b1",
      assertCurrent: () => { sceneABackupChecked += 1; throw new Error("BACKUP_1_REVOKED"); },
    }],
  });
  assert.equal(sceneA.value, "from healthy primary");
  assert.equal(sceneABackupChecked, 0);
  assert.deepEqual(healthyServer.keys, ["Bearer KEY_PRIMARY"]);
  assert.deepEqual(sceneA.attempts.map(attempt => attempt.target), ["primary"]);

  // Scene B: backup #1 and backup #2 share endpoint+model; backup #1 is revoked so its key must NEVER leave over HTTP.
  let b1Checked = 0, b2Checked = 0;
  await assert.rejects(adapter.inference.completeTextResult({
    protocol: "openai-compatible", endpoint: `${throttleServer.endpoint}/chat/completions`, model: "m", prompt: "hi",
    credential_ref: "cred-primary", resolveCredential,
    fallback: [
      {
        protocol: "openai-compatible", endpoint: `${sharedBackup.endpoint}/chat/completions`, model: "m", credential_ref: "cred-b1",
        assertCurrent: () => { b1Checked += 1; throw new Error("BACKUP_1_REVOKED"); },
      },
      {
        protocol: "openai-compatible", endpoint: `${sharedBackup.endpoint}/chat/completions`, model: "m", credential_ref: "cred-b2",
        assertCurrent: () => { b2Checked += 1; },
      },
    ],
  }), /BACKUP_1_REVOKED/);
  assert.equal(b1Checked, 1);
  assert.equal(b2Checked, 0);
  assert.deepEqual(sharedBackup.keys, [], "revoked backup #1 key must never be sent");
});

test("a material read on the backup can be followed by the final answer on the default with the same model id", async t => {
  let sends = 0;
  const readNote: Reply = response => {
    const tool = { index: 0, id: "read1", type: "function", function: { name: "read_text_material", arguments: JSON.stringify({ material_id: "note-1", page_size: 50 }) } };
    response.writeHead(200, { "content-type": "text/event-stream" });
    const chunks = [{ delta: { role: "assistant", tool_calls: [tool] }, finish_reason: null }, { delta: {}, finish_reason: "tool_calls" }];
    response.end(chunks.map(choice => "data: " + JSON.stringify({ model: "m", choices: [{ index: 0, ...choice }] }) + "\n\n").join("") + "data: [DONE]\n\n");
  };
  const models = await twoModels(t, () => ++sends <= 3 ? status(503) : answer("answer after reading"), () => readNote);
  models.confirm(models.backup.origin);
  const result = await models.generate()("summarize", { text_materials: [{ material_id: "note-1", title: "Note", text: "Read me.", delivery: "on-demand" }] });
  assert.equal(result.value, "answer after reading");
  assert.deepEqual([models.primary.keys.length, models.backup.keys.length], [4, 1]);
  assert.deepEqual(result.attempts.map(item => item.target), ["primary", "primary", "primary", "fallback", "primary"]);
  await models.moveBackup("http://127.0.0.1:9/v1");
  result.validateResult();
  await withMolisWorkProjectCatalog({ homeDirectory: models.home }, catalog => {
    catalog.models.upsert({ ...catalog.models.get("a-primary")!, enabled: false });
  });
  assert.throws(() => result.validateResult(), { code: "actions.configuration_changed" });
});

test("retry on the backup retains the binding of the answering request", async t => {
  let sends = 0;
  const models = await twoModels(t, () => status(503), () => ++sends === 1 ? status(503) : answer("answer on retry"));
  models.confirm(models.backup.origin);
  const result = await models.generate()("summarize");
  assert.equal(result.value, "answer on retry");
  assert.equal(result.attempts.at(-1)?.kind, "retry");
  await models.moveBackup("http://127.0.0.1:9/v1");
  assert.throws(() => result.validateResult(), { code: "actions.configuration_changed" });
});

test("the call with reader tools (on-demand materials, an Agent run) retries and goes on to the backup the same way", { timeout: 30_000 }, async t => {
  const models = await twoModels(t, () => status(429));
  models.confirm(models.backup.origin);
  const text_materials = [{ material_id: "note-1", title: "Note", text: "The whole note, read only when asked for.", delivery: "on-demand" as const }];
  const result = await models.generate()("summarize the note", { text_materials });
  assert.equal(result.value, "from backup");
  assert.deepEqual(result.attempts.map(attempt => [attempt.kind, attempt.outcome]),
    [["first", "failed"], ["retry", "failed"], ["retry", "failed"], ["fallback", "completed"]]);
  assert.deepEqual([models.primary.keys.length, models.backup.keys.length], [3, 1]);
  assert.ok(models.backup.tools[0]!.length > 0, "the backup is offered the same reader tools as the default");
  assert.deepEqual(models.backup.tools[0], models.primary.tools[0]);
});

for (const path of ["plain", "reader tools"] as const) {
  const options = path === "plain" ? {} : { text_materials: [{ material_id: "note-1", title: "Note", text: "The note.", delivery: "on-demand" as const }] };
  test(`${path}: cancelled while waiting to retry, or refused at the next dispatch, nothing more is sent to the default or the backup`, { timeout: 30_000 }, async t => {
    await t.test("cancelled during the retry wait", async t => {
      const controller = new AbortController();
      // The default asks for a two-second wait; the person cancels as soon as the first refusal is in.
      const models = await twoModels(t, () => response => { status(503, 2)(response); setImmediate(() => controller.abort()); });
      models.confirm(models.backup.origin);
      await assert.rejects(models.generate()("say hello", { ...options, signal: controller.signal }), { name: "AbortError" });
      assert.deepEqual([models.primary.keys.length, models.backup.keys.length], [1, 0]);
    });
    await t.test("authority withdrawn before the retry is sent", async t => {
      const models = await twoModels(t, () => status(503));
      models.confirm(models.backup.origin);
      // Withdrawn once the first request has reached the default: the check before the next dispatch refuses it.
      const beforeDispatch = () => { if (models.primary.keys.length > 0) throw new ActionError("actions.forbidden", "withdrawn", { text_key: "" }); };
      await assert.rejects(models.generate()("say hello", { ...options, beforeDispatch }), { code: "actions.forbidden" });
      assert.deepEqual([models.primary.keys.length, models.backup.keys.length], [1, 0], "no retry and no switch once refused");
    });
  });
}

for (const path of ["plain", "reader tools"] as const) {
  const options = path === "plain" ? {} : { text_materials: [{ material_id: "note-1", title: "Note", text: "The note.", delivery: "on-demand" as const }] };
  test(`${path}: a backup changed while the default waits to retry is never sent to: switched off, moved, or no longer the person's backup`, { timeout: 60_000 }, async t => {
  for (const [name, change] of [
    ["switched off", (models: Awaited<ReturnType<typeof twoModels>>) => withMolisWorkProjectCatalog({ homeDirectory: models.home }, catalog => {
      catalog.models.upsert({ ...catalog.models.get("b-backup")!, enabled: false });
    })],
    ["moved", (models: Awaited<ReturnType<typeof twoModels>>) => models.moveBackup("http://127.0.0.1:9/v1")],
    ["no longer the backup", (models: Awaited<ReturnType<typeof twoModels>>) => models.clearBackup()],
  ] as const) {
    await t.test(name, async t => {
      let models: Awaited<ReturnType<typeof twoModels>> | undefined, changed = false;
      // The default refuses with a one-second wait; the backup changes as soon as that first refusal is in.
      models = await twoModels(t, () => response => {
        status(503, 1)(response);
        if (!changed) { changed = true; setImmediate(() => { void change(models!); }); }
      });
      models.confirm(models.backup.origin);
      await assert.rejects(models.generate()("say hello", options), (error: Error & { code?: string }) => {
        assert.match(String(error.code), /configuration_changed|credential_changed|model_required/);
        return true;
      });
      assert.ok(changed);
      assert.equal(models.backup.keys.length, 0, "nothing reaches the backup");
      assert.equal(models.primary.keys.length, 3, "the default still had its retries");
    });
  }
  });
}

test("a backup is sent this same request only when its model settings take it: the pictures it carries, the output asked for, the request inside its window", { timeout: 60_000 }, async t => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  const long = "Read this through. ".repeat(4_000);
  type Models = Awaited<ReturnType<typeof twoModels>>;
  for (const [name, prepare, prompt, switches] of [
    ["marked as not seeing pictures, for a call that carries one", (models: Models) => models.setModel("b-backup", { vision: false }), "Describe the picture.", false],
    ["a smaller output limit than the call asks for", async (models: Models) => {
      await models.setModel("a-primary", { max_output_tokens: 8_000 }); await models.setModel("b-backup", { max_output_tokens: 4_000 });
    }, "say hello", false],
    ["the same output limit", async (models: Models) => {
      await models.setModel("a-primary", { max_output_tokens: 8_000 }); await models.setModel("b-backup", { max_output_tokens: 8_000 });
    }, "say hello", true],
    ["a window the request does not fit", (models: Models) => models.setModel("b-backup", { context_tokens: 4_000 }), long, false],
    ["a small window the request fits", (models: Models) => models.setModel("b-backup", { context_tokens: 4_000 }), "say hello", true],
  ] as const) {
    await t.test(name, async t => {
      const models = await twoModels(t, () => status(429));
      models.confirm(models.backup.origin);
      await prepare(models);
      await writeFile(join(models.home, "picture.png"), png);
      const images = name.startsWith("marked") ? { images: [{ root_path: models.home, relative_path: "picture.png" }] } : {};
      const run = models.generate()(prompt, images);
      if (switches) assert.equal((await run).value, "from backup");
      else await assert.rejects(run, { code: "model_provider.rate_limited" }, "the default's own refusal stands");
      assert.deepEqual([models.primary.keys.length, models.backup.keys.length], [3, switches ? 1 : 0]);
    });
  }
});

test("a call for the models kept in a Home never takes a development key from the environment instead", async t => {
  const home = await mkdtemp(join(tmpdir(), "host-model-saved-only-")), before = process.env.MINIMAX_API_KEY;
  process.env.MINIMAX_API_KEY = "development-key";
  t.after(async () => { if (before === undefined) delete process.env.MINIMAX_API_KEY; else process.env.MINIMAX_API_KEY = before; await rm(home, { recursive: true, force: true }); });
  assert.ok(hostTextGeneration({ homeDirectory: home }), "where nothing is kept, the key stands in");
  assert.equal(hostTextGeneration({ homeDirectory: home, savedOnly: true }), undefined);
});

test("no backup for a call that names its model, for a refused key, or for a backup moved from the address the person confirmed", { timeout: 30_000 }, async t => {
  await t.test("a named model is kept", async t => {
    const models = await twoModels(t, () => status(429));
    models.confirm(models.backup.origin);
    await assert.rejects(models.generate({ provider_id: "a-primary", model_id: "m" })("say hello"), { code: "model_provider.rate_limited" });
    assert.equal(models.primary.keys.length, 3);
    assert.equal(models.backup.keys.length, 0);
  });
  await t.test("a refused key is neither retried nor handed to the backup", async t => {
    const models = await twoModels(t, () => status(401));
    models.confirm(models.backup.origin);
    await assert.rejects(models.generate()("say hello"), { code: "model_provider.key_rejected" });
    assert.equal(models.primary.keys.length, 1);
    assert.equal(models.backup.keys.length, 0);
  });
  await t.test("a backup whose address changed since it was confirmed is not used", async t => {
    const models = await twoModels(t, () => status(503));
    models.confirm("http://127.0.0.1:1");
    await assert.rejects(models.generate()("say hello"), { code: "model_provider.provider_failed" });
    assert.equal(models.primary.keys.length, 3);
    assert.equal(models.backup.keys.length, 0);
  });
});
