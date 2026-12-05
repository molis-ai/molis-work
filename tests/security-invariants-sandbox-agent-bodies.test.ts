import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sign } from "node:crypto";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest, PluginPackageBundle, PluginPackagePayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginPackageSigningBytes, MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime";
import { PluginInstallService, PluginPackageStore, readCodePackage } from "@molis-ai/molis-work-app-local-host";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { newPublisher, packageFiles, packageMethod, payloadOf, type PackageFiles } from "./fixtures/code-package.js";

// S-105: a signed package's methods (SKP-08, SKC-03) are complete Skill declarations whose bodies are the package's own files. A code
// package (batch 113 X-2a) ships its methods under `skills/<skill_id>/SKILL.md` and nothing else of an Agent's text: what it declares
// wrongly is refused by the install preview before anything is written.

const METHOD = "proofread", METHOD_BODY = `skills/${METHOD}/SKILL.md`;
function textPackage(publisher = newPublisher(), change?: (manifest: PluginManifest, files: PackageFiles) => void) {
  const { files, manifest } = packageFiles(publisher.identity, (files, manifest) => {
    files[METHOD_BODY] = "逐条核对可验证的事实。";
    const declared: PluginManifest = { ...manifest, methods: [packageMethod(METHOD, "校对", "逐项核对事实")] };
    change?.(declared, files);
    return declared;
  });
  const payload = payloadOf(manifest, files);
  payload.files.sort((a, b) => a.path.localeCompare(b.path, "en"));
  return { publisher, payload };
}
/** Deliberately invalid declarations are re-signed: refusal must concern their content, not a broken signature. */
function rawSigned(payload: PluginPackagePayload, publisher: ReturnType<typeof newPublisher>): PluginPackageBundle {
  payload.files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { payload, signature: { algorithm: "ed25519", value_base64: sign(null, pluginPackageSigningBytes(payload), publisher.keys.privateKey).toString("base64") },
    publisher_key: { algorithm: "ed25519", spki_base64: publisher.signer.public_key_spki_base64 } };
}

async function previewHarness() {
  const home = await mkdtemp(join(tmpdir(), "signed-text-preview-")), ledger = new MemoryPluginConsentLedger();
  const writes: string[] = [];
  const service = new PluginInstallService({ ledger, packages: new PluginPackageStore(home), installed: async () => [], control: async () => ({ state: "disabled" }),
    installInProject: async () => { writes.push("project"); } });
  return { home, service, unchanged() { assert.deepEqual(writes, []); assert.equal(existsSync(join(home, "plugin-packages")), false); },
    close: () => rm(home, { recursive: true, force: true }) };
}
const previewWho = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "text-test" };

test("RAC-2636 SKP-08 SKC-03 a signed method keeps its own skill_id and body, and grants no tools and no agent:run", () => {
  const read = readCodePackage(textPackage().payload);
  assert.deepEqual(read.manifest.methods![0]!.tools, []);
  assert.equal(read.manifest.methods![0]!.skill_id, METHOD);
  assert.ok(!read.manifest.permissions.some(item => item.permission === "agent:run"));
  const body = read.agentBodies[0]!;
  assert.equal(body.entry_id, METHOD);
  assert.equal(body.body, "逐条核对可验证的事实。");
});

test("SKP-08 SKC-03 a code package method declares its tools as any plugin's method does, and they are read as declared", () => {
  const { payload } = textPackage(undefined, manifest => { Object.assign(manifest, { methods: [{ ...manifest.methods![0]!, tools: ["find-capabilities"] }] }); });
  assert.deepEqual(readCodePackage(payload).manifest.methods![0]!.tools, ["find-capabilities"]);
});

// RAC-2637 S-105, SKP-08, SKC-03: a signed method is a complete Skill declaration; any other key, a tool outside the business tools, a missing body
// path or a missing `description` / `applies_to` is refused before anything is written.
for (const [label, change, refusal] of [
  ["an unknown key", { unknown: "forbidden" }, /不能写 "unknown"/],
  ["a tool outside the business tools", { tools: ["run-command"] }, /只能使用业务工具/],
  ["no body path", { body: undefined }, /要写 body/],
  ["no description", { description: undefined }, /要写 description/],
  ["no applies_to", { applies_to: undefined }, /要写 applies_to/],
  ["an applies_to outside the list", { applies_to: "everyone" }, /applies_to「everyone」不是这里有的场景/],
] as const) {
  test(`RAC-2637 S-105 SKP-08 SKC-03 a signed method with ${label} is refused before any install effect`, async () => {
    const h = await previewHarness();
    try {
      const { publisher, payload } = textPackage(undefined, manifest => {
        const method: Record<string, unknown> = { ...manifest.methods![0]!, ...change };
        for (const key of Object.keys(method)) if (method[key] === undefined) delete method[key];
        Object.assign(manifest, { methods: [method] });
      });
      await assert.rejects(h.service.preview({ bundle: rawSigned(payload, publisher) }, previewWho), refusal); h.unchanged();
    } finally { await h.close(); }
  });
}

test("SKP-08 SKC-03 the three-key method of the earlier package format is refused, not read or converted", async () => {
  const h = await previewHarness();
  try {
    const { publisher, payload } = textPackage(undefined, (manifest, files) => {
      Object.assign(manifest, { methods: [{ name: "校对", purpose: "逐项核对事实", body: "skills/old/method.md" }] });
      files["skills/old/method.md"] = "逐条核对可验证的事实。"; delete files[METHOD_BODY];
    });
    await assert.rejects(h.service.preview({ bundle: rawSigned(payload, publisher) }, previewWho), (error: unknown) => {
      assert.equal((error as { code?: string }).code, "plugin.declaration_invalid"); assert.match(String((error as Error).message), /方法声明不合法/); return true;
    });
    h.unchanged();
    assert.throws(() => readCodePackage(payload), /方法声明不合法/);
  } finally { await h.close(); }
});

/** The refusal a package check throws, as the install preview reads it: the message and the problems it lists. */
function refusalOf(run: () => unknown): { message: string; problems: unknown } {
  try { run(); } catch (error) {
    assert.equal((error as { code?: string }).code, "plugin.declaration_invalid");
    return { message: (error as Error).message, problems: (error as { details?: { problems?: unknown } }).details?.problems };
  }
  assert.fail("the package was read");
}

test("SKP-08 SKC-03 a signed method whose body file is missing is refused naming the Skill and the quoted path", () => {
  const { payload } = textPackage(undefined, (_manifest, files) => { delete files[METHOD_BODY]; });
  assert.deepEqual(refusalOf(() => readCodePackage(payload)), {
    message: `${JSON.stringify(METHOD_BODY)}：包里找不到`,
    problems: [{ skill_id: METHOD, path: METHOD_BODY, reason: "包里找不到" }],
  });
});

test("RAC-2637 S-105 extra Agent fields permit preview and supply neither prompt bodies nor permissions", async () => {
  const agent = (stray: boolean) => ({
    roles: [{ role_id: "reviewer", version: 1, name: "审阅", ...(stray ? { grants: "all" } : {}) }],
    prompts: [{ prompt_id: "reviewer", version: 1, ...(stray ? { body: "agent/reviewer.md" } : {}) }, { prompt_id: "checker", version: 1 }],
    subagents: { parent_role_ids: ["reviewer"], roles: [{ role_id: "checker", version: 1, name: "核对", ...(stray ? { sandbox: "off" } : {}) }],
      ...(stray ? { budget: 0 } : {}) },
    ...(stray ? { execution: "anything" } : {}),
  });
  const clean = textPackage(undefined, manifest => { Object.assign(manifest, { agent: agent(false) }); });
  const { publisher, payload } = textPackage(clean.publisher, manifest => { Object.assign(manifest, { agent: agent(true) }); });
  const read = readCodePackage(payload);
  assert.deepEqual(read.agentBodies, readCodePackage(clean.payload).agentBodies);
  assert.deepEqual(read.agentBodies.map(body => body.entry_id), [METHOD]);
  const parsed = parsePluginManifest(payload.manifest);
  assert.deepEqual(parsed.agent!.roles.map(role => role.role_id), ["reviewer"]);
  assert.deepEqual(parsed.agent!.subagents!.roles.map(role => role.role_id), ["checker"]);
  const h = await previewHarness();
  try {
    const preview = await h.service.preview({ bundle: rawSigned(payload, publisher) }, previewWho);
    const baseline = await h.service.preview({ bundle: rawSigned(clean.payload, publisher) }, previewWho);
    assert.deepEqual(preview.preview.permissions, baseline.preview.permissions);
    assert.deepEqual(preview.preview.declarations, baseline.preview.declarations);
    h.unchanged();
  } finally { await h.close(); }
  assert.throws(() => parsePluginManifest({ ...payload.manifest, agent: { ...agent(true), prompts: [{ prompt_id: "reviewer", version: 1, layer: "task" }] } }), /不能声明为 task 层/);
  assert.throws(() => parsePluginManifest({ ...payload.manifest, databases: { foreign: {} } }), /databases.*foreign/);
  const ownerFiles = { store_name: "notes", read_permission: "storage:private", write_permission: "storage:private", entries: [{ name: "notes", kind: "directory" }] };
  assert.doesNotThrow(() => parsePluginManifest({ ...payload.manifest, owner_files: ownerFiles }));
  assert.throws(() => parsePluginManifest({ ...payload.manifest, owner_files: { ...ownerFiles, foreign: true } }), /owner_files.*foreign/);
});

test("RAC-383 S-84 every file outside the code package format is named, quoted and cut to 200 units", async () => {
  const long = `notes/${"x".repeat(300)}.md`, shown = `${long.slice(0, 200)}…`, odd = "extra\n：伪造的原因.txt";
  const { publisher, payload } = textPackage();
  for (const path of [long, odd]) payload.files.push({ path, content_base64: Buffer.from("hello").toString("base64") });
  payload.files.sort((a, b) => a.path.localeCompare(b.path, "en"));
  const { message, problems } = refusalOf(() => readCodePackage(payload));
  const reason = "插件包的格式里没有这个文件";
  assert.deepEqual(problems, [long, odd].sort((a, b) => a.localeCompare(b, "en")).map(path => ({ path: path === long ? shown : path, reason })));
  assert.equal(message, (problems as Array<{ path: string }>).map(problem => `${JSON.stringify(problem.path)}：${reason}`).join("；"));
  assert.ok(message.includes(JSON.stringify(odd)) && !message.includes(odd), "a line break in a path stays escaped in the message");
  const h = await previewHarness();
  try {
    await assert.rejects(h.service.preview({ bundle: rawSigned(payload, publisher) }, previewWho), (error: unknown) => (error as Error).message === message);
    h.unchanged();
  } finally { await h.close(); }
});
