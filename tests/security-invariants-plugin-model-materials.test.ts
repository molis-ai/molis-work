import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { requestEnvelope } from "./coding-request-data.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginModelFailure, PluginModelResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { hostTextGeneration, type HostTextRequestOptions } from "@molis-ai/molis-work-app-local-host";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { planPromptMaterials, promptCallData } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { AGENT_TEXT_MATERIAL_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { deferred } from "./fixtures/home-runtime.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { gif, modelRuntimeFixture, png } from "./fixtures/plugin-model-runtime.js";

for (const format of ["openai-chat-completions", "anthropic-messages"] as const) {
  test(`W5-01-SHM-01 Runtime ${format} preserves original image snapshots and the actual inference receipt`, { timeout: 60_000 }, async t => {
    const f = await modelRuntimeFixture(t, format);
    const key = `${f.probe.id}/${f.probe.instruction.prompt_id}`;
    assert.equal((await f.request("/api/agent-definitions/prompt", { method: "POST", body: { key, body: "SHM_PERSON_OVERRIDE" } })).status, 200);
    const bytes = new Uint8Array(png), selection = { ...f.selection };
    const images = [{ bytes, label: "../original.png" }, { bytes: new Uint8Array(gif), label: "second.gif" }, { bytes, label: "duplicate.png" }];
    let result!: PluginModelResult;
    await f.invoke(async model => {
      const pending = f.complete(model, { images, selection, output: { schema: { type: "object" } } });
      bytes.fill(0); images[0]!.label = "changed"; selection.model_id = "text";
      result = await pending; result.validateResult(); return result.text;
    });
    assert.deepEqual(result.value, { answer: "original" });
    assert.deepEqual(result.execution, f.receipts.at(-1));
    assert.equal(result.execution?.configuredModel, "vision");
    assert.deepEqual(result.execution?.reportedModels, ["reported-vision"]);
    assert.deepEqual(result.usage, { input_tokens: 12, output_tokens: 2 });
    assert.equal(result.execution?.usage[0]?.cost.source, "unknown");
    assert.equal(result.execution?.usage[0]?.cost.amount, undefined);
    assert.deepEqual(f.sources.map(source => source.bytes), [png, gif, png]);
    assert.deepEqual(f.sources.map(source => source.label), ["../original.png", "second.gif", "duplicate.png"]);
    assert.ok(f.sources.every(source => source.mode === 0o600 && source.directoryMode === 0o700));
    const sent = JSON.stringify(f.requests[0]);
    assert.match(sent, /SHM_PERSON_OVERRIDE/);
    for (const image of [png, gif]) assert.ok(sent.includes(image.toString("base64")), "provider receives each original image");
    const blocks = f.requests[0]!.messages.at(-1)!.content;
    assert.ok(Array.isArray(blocks));
    const encoded = blocks.flatMap((block: { type: string; image_url?: { url: string }; source?: { data: string } }) =>
      block.type === "image_url" ? [block.image_url!.url.split(",")[1]] : block.type === "image" ? [block.source!.data] : []);
    assert.deepEqual(encoded, [png, gif, png].map(image => image.toString("base64")));
    await f.assertClean();
  });
}

test("W5-01-SHM-01 an answer that is not JSON is handed over with its completed receipt and guard; provider failures keep their actual receipts and guards", { timeout: 60_000 }, async t => {
  const f = await modelRuntimeFixture(t);
  // Asked for JSON, answered otherwise: the answer is paid for and is the plugin's, as text (decision 70), with the same receipt and guard.
  f.answer(async () => ({ text: "not-json" }));
  let kept!: PluginModelResult;
  await f.invoke(async (model, caller) => { kept = await f.complete(model, { output: { schema: { type: "object" } }, images: [{ bytes: png }] }); await caller.beforeEffect(); kept.validateResult(); return kept.text; });
  assert.deepEqual([kept.text, kept.json_invalid, "value" in kept], ["not-json", true, false]);
  assert.deepEqual(kept.execution, f.receipts.at(-1));
  assert.equal(kept.execution?.state, "completed");
  await f.assertClean();
  for (const failure of ["provider", "empty"] as const) {
    f.answer(async () => failure === "provider" ? { text: "", status: 400 } : { text: "" });
    let caught!: PluginModelFailure;
    await f.invoke(async model => {
      try { await f.complete(model, { output: { schema: { type: "object" } }, images: [{ bytes: png }] }); assert.fail("invalid result must reject"); }
      catch (error) {
        assert.ok(error instanceof ActionError); caught = error;
        assert.equal(typeof caught.validateResult, "function"); caught.validateResult!();
        assert.deepEqual(caught.execution, f.receipts.at(-1));
        return "recordable failure";
      }
    });
    assert.equal(caught.code, "plugin.model_failed");
    // An empty reply to a structured request (an object schema, decision Q7) fails Prologue's structure check: the run itself failed.
    assert.equal(caught.execution?.state, "failed");
    assert.ok(caught.execution?.run_ref.id);
    await f.assertClean();
  }
});

// BL-355: many images are one call. The plugin model service sets no count or size of its own (D-30); the Host's inference has its own case (prologue-inference-images).
test("W5-01-SHM-01 fifty images are one call: the plugin model service sends every one, in order", { timeout: 60_000 }, async t => {
  const f = await modelRuntimeFixture(t);
  const pictures = Array.from({ length: 50 }, (_, index) => Buffer.concat([png, Buffer.from([index])]));
  await f.result({ images: pictures.map(bytes => ({ bytes })) });
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.sources.map(source => source.bytes), pictures);
  const sent = JSON.stringify(f.requests[0]);
  for (const bytes of pictures) assert.equal(sent.split(bytes.toString("base64")).length - 1, 1, "each image reaches the model exactly once");
  await f.assertClean();
});

test("W5-01-SHM-01 false images, empty images and nonvision models refuse without dispatch or invented receipts", { timeout: 60_000 }, async t => {
  const f = await modelRuntimeFixture(t);
  for (const request of [
    { images: [{ bytes: Buffer.from("not an image") }] },
    { images: [{ bytes: new Uint8Array(0) }] },
    { images: [{ bytes: png }], selection: { ...f.selection, model_id: "text" } },
  ]) {
    await assert.rejects(f.result(request), error => { assert.ok(error instanceof Error); assert.equal((error as PluginModelFailure).execution, undefined); return true; });
    assert.equal(f.requests.length, 0); await f.assertClean();
  }
});

// A change to what the answer came from (the connection, the provider turned off) or to who may have it drops it (C-09); an edit that leaves
// both alone, such as the vision mark of a call without pictures, keeps it (decision 70, D-34).
for (const change of ["unchanged", "vision", "connection", "disabled", "revoke", "grant", "restart"] as const) {
  test(`W5-01-SHM-02 actual final beforeEffect barrier rejects ${change} and permits only an answer still bound the same way`, { timeout: 60_000 }, async t => {
    const f = await modelRuntimeFixture(t), entered = deferred(), release = deferred();
    let finalWait = false, revoked = false;
    const pending = f.invoke(async (model, caller) => {
      const result = await f.complete(model);
      finalWait = true; await caller.beforeEffect(); result.validateResult();
      f.probe.contexts.at(-1)!.services!.storage!.set("committed", result.text);
      return result.text;
    }, { validate_authority: async () => { if (finalWait) { entered.resolve(); await release.promise; } },
      assert_authority_current: () => { if (revoked) throw new ActionError("actions.forbidden", "original caller revoked", { text_key: "" }); } });
    const outcome = pending.then(value => ({ value }), error => ({ error }));
    try {
      await entered.promise;
      if (change === "connection") withConnectorConnections(f.home, store => store.disconnect(f.connectionId));
      if (change === "vision") await f.save(true, false);
      if (change === "disabled") await f.save(false);
      if (change === "revoke") revoked = true;
      if (change === "grant") {
        await f.platform.runtime.stop(f.install.install_id);
        // The person switches model:invoke off for it in the permission service (perm-11b).
        await setServiceSwitch(f.host.permissions!.service, f.probe.id, f.project.project_id, "model:invoke", false);
        await f.platform.supervisor.restart(f.probe.id);
      }
      if (change === "restart") { await f.platform.runtime.stop(f.install.install_id); await f.platform.supervisor.restart(f.probe.id); }
    } finally { release.resolve(); }
    const result = await outcome;
    if (change === "unchanged" || change === "vision") { assert.ok("value" in result); assert.ok(f.probe.contexts.at(-1)!.services!.storage!.get("committed")); }
    else {
      assert.ok("error" in result);
      if (change === "connection" || change === "disabled") assert.equal(result.error.code, "actions.configuration_changed");
      assert.equal(f.probe.contexts.at(-1)!.services!.storage!.get("committed"), null);
    }
  });
}

test("W5-01-SHM-02 a provider failure cannot be recorded after its binding changes during final beforeEffect", { timeout: 60_000 }, async t => {
  const f = await modelRuntimeFixture(t), entered = deferred(), release = deferred();
  f.answer(async () => ({ text: "", status: 400 }));
  let finalWait = false;
  const pending = f.invoke(async (model, caller) => {
    let failure!: PluginModelFailure;
    try { await f.complete(model); assert.fail("provider failure expected"); }
    catch (error) { assert.ok(error instanceof ActionError); failure = error; }
    assert.ok(failure.execution); assert.equal(typeof failure.validateResult, "function");
    finalWait = true; await caller.beforeEffect(); failure.validateResult!();
    f.probe.contexts.at(-1)!.services!.storage!.set("failed", failure.message);
    return "failed";
  }, { validate_authority: async () => { if (finalWait) { entered.resolve(); await release.promise; } } });
  const rejected = assert.rejects(pending, { code: "actions.configuration_changed" });
  try { await entered.promise; withConnectorConnections(f.home, store => store.disconnect(f.connectionId)); }
  finally { release.resolve(); }
  await rejected;
  assert.equal(f.probe.contexts.at(-1)!.services!.storage!.get("failed"), null);
});

test("W5-01-SHM-02 a result guard cannot survive its action or be borrowed by the next action", { timeout: 60_000 }, async t => {
  const f = await modelRuntimeFixture(t), release = deferred();
  let result!: PluginModelResult, expired!: Promise<void>;
  await f.invoke(async model => {
    result = await f.complete(model);
    expired = release.promise.then(() => { assert.throws(() => result.validateResult(), { code: "actions.expired" }); });
    return result.text;
  });
  release.resolve(); await expired;
  await f.invoke(async () => { assert.throws(() => result.validateResult(), { code: "plugin.model_action_required" }); return "refused"; });
});

test("W5-01-SHM-03 choices use live metadata with zero requests/decryption and refuse revoked or stopped installations", { timeout: 60_000 }, async t => {
  const f = await modelRuntimeFixture(t), secrets = runWithMolisWorkHome(f.home, () => createFileSecretStore());
  let reads = 0;
  const get = secrets.get.bind(secrets);
  t.mock.method(secrets, "get", (ref: string) => { reads++; return get(ref); });
  const model = f.model();
  const choices = (read = () => model.choices()) => {
    const beforeReads = reads, beforeRequests = f.requests.length;
    try { return read(); }
    finally {
      assert.equal(reads - beforeReads, 0, "each choices read must not decrypt credentials");
      assert.equal(f.requests.length - beforeRequests, 0, "each choices read must not contact the provider");
    }
  };
  assert.deepEqual(choices(), [
    { provider_id: "shm", model_id: "vision", label: "SHM · vision", vision: true, reasoning_effort: false },
    { provider_id: "shm", model_id: "text", label: "SHM · text", vision: false, reasoning_effort: false },
  ]);
  assert.doesNotMatch(JSON.stringify(choices()), /credential|http|secret|token/);
  await f.save(false); assert.deepEqual(choices(), []);
  await f.save(); assert.equal(choices().length, 2);
  withConnectorConnections(f.home, store => store.disconnect(f.connectionId));
  assert.deepEqual(choices(), []);
  assert.equal(f.requests.length, 0);
  // Batch 113 P3 (coordinator ruling 12-05, not the user's words; as SYS-15-N2): the installation's own grant no longer decides a read or local
  // write service, so revoking is the person's revocation in the permission service, of both permissions that let the list be read
  // (was: the installation re-granted without model:invoke and restarted).
  for (const permission of ["model:read", "model:invoke"]) {
    await f.host.permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: f.project.project_id },
      { scope: { kind: "partition", partitionId: f.project.project_id }, subjectKey: pluginSubjectKey(f.probe.id), capability: capability.service(permission), enabled: false });
  }
  const revokedModel = f.model();
  assert.throws(() => choices(() => revokedModel.choices()), { code: "plugin.grant_denied" });
  await f.platform.runtime.stop(f.install.install_id);
  // BL-411: once stopped, the refusal throws nothing outside every call; `choices` still checks nothing was decrypted or sent.
  assert.equal(choices(() => revokedModel.choices()), undefined);
});

test("W5-01-SHM-03 C-09 turning model use off for a plugin ends its model call under way: nothing is handed back", { timeout: 60_000 }, async t => {
  // 统筹 12-05 security review (not the user's words): turning off a service only the space's default let through stores a refusal and takes
  // no allow away, yet it is a revocation all the same, so the call under way on it is told at once and ends (was: it ran on to its answer).
  const f = await modelRuntimeFixture(t), entered = deferred(), release = deferred();
  f.answer(async () => { entered.resolve(); await release.promise; return { text: "late answer" }; });
  let handed = false;
  const pending = f.invoke(async model => { await f.complete(model, {}); handed = true; return "late"; });
  const rejected = assert.rejects(pending, { code: "plugin.grant_denied" });
  try {
    await entered.promise;
    await f.host.permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: f.project.project_id },
      { scope: { kind: "partition", partitionId: f.project.project_id }, subjectKey: pluginSubjectKey(f.probe.id), capability: capability.service("model:invoke"), enabled: false });
    await rejected;
  } finally { release.resolve(); }
  assert.equal(handed, false, "the answer is not handed to the plugin");
});

test("W5-01-SHM-01 cancellation releases Host image sources and SDK intake resources on owner close", { timeout: 60_000 }, async t => {
  const f = await modelRuntimeFixture(t), entered = deferred(), release = deferred(), controller = new AbortController();
  f.answer(async () => { entered.resolve(); await release.promise; return { text: "late image answer" }; });
  let handed = false;
  const pending = f.invoke(async model => { await f.complete(model, { images: [{ bytes: png }] }); handed = true; return "late"; }, { signal: controller.signal });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  try { await entered.promise; controller.abort(); await rejected; await f.host.close(); await f.assertClean(); }
  finally { release.resolve(); }
  assert.equal(handed, false);
});

test("S-15 draft overflow reaches only its caller-scoped material reader in exact pages", async t => {
  const home = await mkdtemp(join(tmpdir(), "inference-text-material-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const material = '  original "draft"\r\n' + "A".repeat(60_001) + "🪁tail  ";
  const pages: string[] = [];
  const requests: string[] = [];
  const endpoint = await loopbackModel(t, async (_url, request) => {
    const body = JSON.parse(request.body);
    requests.push(request.body);
    const result = body.messages.at(-1)?.content;
    const block = Array.isArray(result) && result.find((part: { type: string }) => part.type === "tool_result");
    let cursor: string | undefined;
    if (block) {
      const page = JSON.parse(typeof block.content === "string" ? block.content : block.content[0].text);
      pages.push(page.text);
      if (!page.next_cursor) return cogniaScriptedResponse(undefined, '{"ok":true}');
      cursor = page.next_cursor;
    }
    const [reader] = body.tools;
    assert.deepEqual(body.tools.map((tool: { name: string }) => tool.name), ["read_text_material"]);
    return cogniaScriptedResponse({ name: reader.name, input: { material_id: reader.input_schema.properties.material_id.enum[0], page_size: 12_000, ...(cursor ? { cursor } : {}) } });
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards,
    storageRoot: join(home, "runtime"), app: { appId: "io.molis.material-reader.test", appVersion: "1.0.0" }, modelConfiguration: async () => { throw new Error("unused"); } });
  try {
    const options = { homeDirectory: home, resolveInference: async () => adapter.inference, env: {
      MOLIS_WORK_TEXT_API_KEY: "fixture", MOLIS_WORK_TEXT_BASE_URL: new URL(endpoint).origin, MOLIS_WORK_TEXT_MODEL: "fixture",
    } };
    const schema = { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } } as const;
    for (const output of ["text", { schema }] as const) {
      requests.length = 0;
      pages.length = 0;
      const { materials, text_materials } = planPromptMaterials({ source: "draft", material }, "Draft material", AGENT_TEXT_MATERIAL_CHARS);
      const request: HostTextRequestOptions = { text_materials: text_materials! };
      if (output !== "text") request.structured = output;
      const result = await hostTextGeneration(options)!(promptCallData({ data: "", materials }).text, request);
      assert.equal(result.value, '{"ok":true}');
      assert.deepEqual(result.structured, output === "text" ? undefined : { ok: true });
      assert.ok(requests[0] && !requests[0].includes("🪁tail"));
      assert.equal(pages.join(""), text_materials![0]!.text);
      assert.deepEqual(requestEnvelope(pages.join(""), "draft"), { source: "draft", material });
    }
  } finally { await adapter.close(); }
});
