import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import { agentPrompt, declarationsOf } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest, PluginPackageBundle, PluginPackagePayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { PluginInstallService, PluginPackageStore, readCodePackage } from "@molis-ai/molis-work-app-local-host/testing";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { packageAuthor, packageFiles, packageMethod, payloadOf, type PackageFiles } from "./fixtures/code-package.js";

// S-105: a package's methods (SKP-08, SKC-03) are complete Skill declarations whose bodies are the package's own files. A code
// package ships its methods under `skills/<skill_id>/SKILL.md` and the prompts its Manifest declares under
// `prompts/<prompt_id>.md` (batch 113 X-3): what it declares wrongly is refused by the install preview before anything is written.

const [REVIEWER, CHECKER] = declarationsOf([agentPrompt("reviewer", ""), agentPrompt("checker", "")]);
const METHOD = "proofread", METHOD_BODY = `skills/${METHOD}/SKILL.md`;
function textPackage(publisher = packageAuthor(), change?: (manifest: PluginManifest, files: PackageFiles) => void) {
  const { files, manifest } = packageFiles(publisher.label, (files, manifest) => {
    files[METHOD_BODY] = "逐条核对可验证的事实。";
    const declared: PluginManifest = { ...manifest, methods: [packageMethod(METHOD, "校对", "逐项核对事实")] };
    change?.(declared, files);
    return declared;
  });
  const payload = payloadOf(manifest, files);
  payload.files.sort((a, b) => a.path.localeCompare(b.path, "en"));
  return { payload };
}
/** Build a package with deliberately invalid declarations to exercise the preview checks. */
function rawPackage(payload: PluginPackagePayload): PluginPackageBundle {
  payload.files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { payload };
}

async function previewHarness() {
  const home = await mkdtemp(join(tmpdir(), "package-text-preview-")), ledger = new MemoryPluginConsentLedger();
  const writes: string[] = [];
  const service = new PluginInstallService({ recordInstallConsent: async () => undefined, ledger, packages: new PluginPackageStore(home), installed: async () => [], control: async () => ({ state: "disabled" }),
    installInProject: async () => { writes.push("project"); } });
  return { home, service, unchanged() { assert.deepEqual(writes, []); assert.equal(existsSync(join(home, "plugin-packages")), false); },
    close: () => rm(home, { recursive: true, force: true }) };
}
const previewWho = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "text-test" };

test("RAC-2636 SKP-08 SKC-03 a packaged method keeps its own skill_id and body, and grants no tools and no agent:run", () => {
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

// RAC-2637 S-105, SKP-08, SKC-03: a packaged method is a complete Skill declaration; any other key, a tool outside the business tools, a missing body
// path or a missing `description` / `applies_to` is refused before anything is written.
for (const [label, change, refusal] of [
  ["an unknown key", { unknown: "forbidden" }, /cannot declare "unknown"/],
  ["a tool outside the business tools", { tools: ["run-command"] }, /can only use business tools/],
  ["no body path", { body: undefined }, /needs body/],
  ["no description", { description: undefined }, /needs description/],
  ["no applies_to", { applies_to: undefined }, /needs applies_to/],
  // The install service refuses it (the scene is not one the plugin or an enabled plugin declares) with its own words naming the method.
  ["an applies_to outside the list", { applies_to: "everyone" }, { code: "plugin.declaration_invalid", text_key: "workbench.plugin-install.error.scene-unavailable", text_args: { skill: "校对" } }],
] as const) {
  test(`RAC-2637 S-105 SKP-08 SKC-03 a packaged method with ${label} is refused before any install effect`, async () => {
    const h = await previewHarness();
    try {
      const { payload } = textPackage(undefined, manifest => {
        const method: Record<string, unknown> = { ...manifest.methods![0]!, ...change };
        for (const key of Object.keys(method)) if (method[key] === undefined) delete method[key];
        Object.assign(manifest, { methods: [method] });
      });
      await assert.rejects(h.service.preview({ bundle: rawPackage(payload) }, previewWho), refusal instanceof RegExp ? declarationRefusal(refusal) : refusal); h.unchanged();
    } finally { await h.close(); }
  });
}

test("SKP-08 SKC-03 the three-key method of the earlier package format is refused, not read or converted", async () => {
  const h = await previewHarness();
  try {
    const { payload } = textPackage(undefined, (manifest, files) => {
      Object.assign(manifest, { methods: [{ name: "校对", purpose: "逐项核对事实", body: "skills/old/method.md" }] });
      files["skills/old/method.md"] = "逐条核对可验证的事实。"; delete files[METHOD_BODY];
    });
    const refused = declarationRefusal(/Invalid skill declaration/);
    await assert.rejects(h.service.preview({ bundle: rawPackage(payload) }, previewWho), refused);
    h.unchanged();
    assert.throws(() => readCodePackage(payload), refused);
  } finally { await h.close(); }
});

/** The refusal a package check throws, as the install preview reads it: the message and the problems it lists. */
function refusalOf(run: () => unknown): { message: string; problems: unknown } {
  try { run(); } catch (error) {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "plugin.declaration_invalid");
    assert.equal(error.text_key, "common.error.invalid");
    return { message: error.message, problems: error.details?.problems };
  }
  assert.fail("the package was read");
}

/** No unquoted paths, extra fields or control characters before the full list of escaped paths. */
function assertDiagnosticPaths(message: string, paths: string[]): void {
  const first = message.indexOf('"');
  assert.match(message.slice(0, first), /^[A-Za-z]+(?: [A-Za-z]+)* $/u);
  assert.equal(message.slice(first), paths.map(path => JSON.stringify(path)).join(", "));
}

test("SKP-08 SKC-03 a packaged method whose body file is missing is refused naming the Skill and the quoted path", () => {
  const { payload } = textPackage(undefined, (_manifest, files) => { delete files[METHOD_BODY]; });
  const { message, problems } = refusalOf(() => readCodePackage(payload));
  assertDiagnosticPaths(message, [METHOD_BODY]);
  assert.deepEqual(problems, [{ skill_id: METHOD, path: METHOD_BODY, reason: "Not found in the package" }]);
});

test("S-105 an unknown field of the conversation declaration is refused by name before any install effect", async () => {
  const h = await previewHarness();
  try {
    const { payload } = textPackage(undefined, (manifest, files) => {
      Object.assign(manifest, { agent: { roles: [{ role_id: "reviewer", name: "审阅" }], conversation: { takes_everything: true } }, prompts: [REVIEWER] });
      files["prompts/reviewer.md"] = "逐条审阅。";
    });
    await assert.rejects(h.service.preview({ bundle: rawPackage(payload) }, previewWho), declarationRefusal(/agent\.conversation\.takes_everything is not a field of the conversation declaration/));
    h.unchanged();
  } finally { await h.close(); }
});

test("RAC-2637 S-105 extra Agent fields permit preview and supply neither prompt bodies nor permissions", async () => {
  const agent = (stray: boolean) => ({
    roles: [{ role_id: "reviewer", name: "审阅", ...(stray ? { grants: "all" } : {}) }],
    subagents: { parent_role_ids: ["reviewer"], roles: [{ role_id: "checker", name: "核对", ...(stray ? { sandbox: "off" } : {}) }],
      ...(stray ? { budget: 0 } : {}) },
    ...(stray ? { execution: "anything" } : {}),
  });
  const prompts = (stray: boolean) => [{ ...REVIEWER, ...(stray ? { body: "agent/reviewer.md" } : {}) }, CHECKER];
  // The prompts' bodies are the package's own `prompts/<prompt_id>.md` (X-3); a stray field supplies neither a body nor a permission and is
  // ignored with a reminder (S-105, main #2652).
  const bodies = (files: PackageFiles) => { files["prompts/reviewer.md"] = "逐条审阅。"; files["prompts/checker.md"] = "逐项核对。"; };
  const author = packageAuthor();
  const clean = textPackage(author, (manifest, files) => { Object.assign(manifest, { agent: agent(false), prompts: prompts(false) }); bodies(files); });
  const { payload } = textPackage(author, (manifest, files) => { Object.assign(manifest, { agent: agent(true), prompts: prompts(true) }); bodies(files); });
  const read = readCodePackage(payload), cleanRead = readCodePackage(clean.payload);
  assert.deepEqual(cleanRead.manifest.agent!.roles.map(role => role.role_id), ["reviewer"]);
  assert.deepEqual(read.agentBodies, cleanRead.agentBodies);
  assert.deepEqual(read.promptBodies, cleanRead.promptBodies, "the prompt bodies are the package's files, not a stray body path");
  assert.deepEqual(read.agentBodies.map(body => body.entry_id), [METHOD]);
  const parsed = parsePluginManifest(payload.manifest);
  assert.deepEqual(parsed.agent!.roles.map(role => role.role_id), ["reviewer"]);
  assert.deepEqual(parsed.agent!.subagents!.roles.map(role => role.role_id), ["checker"]);
  const h = await previewHarness();
  try {
    const preview = await h.service.preview({ bundle: rawPackage(payload) }, previewWho);
    const baseline = await h.service.preview({ bundle: rawPackage(clean.payload) }, previewWho);
    assert.deepEqual(preview.preview.permissions, baseline.preview.permissions);
    assert.deepEqual(preview.preview.declarations, baseline.preview.declarations);
    h.unchanged();
  } finally { await h.close(); }
  assert.throws(() => parsePluginManifest({ ...payload.manifest, agent: agent(true), prompts: [{ ...REVIEWER, layer: "task" }, CHECKER] }), declarationRefusal(/layer task cannot be declared/));
  assert.throws(() => parsePluginManifest({ ...payload.manifest, databases: { foreign: {} } }), declarationRefusal(/databases.*foreign/, "plugin.manifest_invalid"));
  const ownerFiles = { read_permission: "storage:private", write_permission: "storage:private", entries: [{ name: "notes", kind: "directory" }] };
  assert.doesNotThrow(() => parsePluginManifest({ ...payload.manifest, owner_files: ownerFiles }));
  assert.throws(() => parsePluginManifest({ ...payload.manifest, owner_files: { ...ownerFiles, foreign: true } }), declarationRefusal(/owner_files.*foreign/, "plugin.manifest_invalid"));
});

test("RAC-383 S-84 every file outside the code package format is named, quoted and cut to 200 units", async () => {
  const long = `notes/${"x".repeat(300)}.md`, shown = `${long.slice(0, 200)}…`, odd = "extra\n：伪造的原因.txt";
  const { payload } = textPackage();
  for (const path of [long, odd]) payload.files.push({ path, content_base64: Buffer.from("hello").toString("base64") });
  payload.files.sort((a, b) => a.path.localeCompare(b.path, "en"));
  const { message, problems } = refusalOf(() => readCodePackage(payload));
  const reason = "插件包的格式里没有这个文件";
  const paths = [long, odd].sort((a, b) => a.localeCompare(b, "en")).map(path => path === long ? shown : path);
  assert.deepEqual(problems, paths.map(path => ({ path, reason })));
  assertDiagnosticPaths(message, paths);
  assert.ok(!message.includes(long) && !message.includes(reason));
  assert.ok(message.includes(JSON.stringify(odd)) && !message.includes(odd), "a line break in a path stays escaped in the message");
  const h = await previewHarness();
  try {
    await assert.rejects(h.service.preview({ bundle: rawPackage(payload) }, previewWho), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "plugin.declaration_invalid");
      assert.equal(error.text_key, "common.error.invalid");
      assert.equal(error.message, message);
      assert.deepEqual(error.details?.problems, problems);
      return true;
    });
    h.unchanged();
  } finally { await h.close(); }
});

// RAC-2636 S-105 (batch 113 X-3): a code package carries the prompts its Manifest declares as its own files, one
// `prompts/<prompt_id>.md` each whatever language the person reads in; a child role's prompt is declared there too.
const ROLE_AGENT = {
  roles: [{ role_id: "reviewer", version: 1, name: "审阅" }],
  subagents: { parent_role_ids: ["reviewer"], roles: [{ role_id: "checker", version: 2, name: "核对" }] },
};
const WORDS = (pluginId: string, locale: string) => JSON.stringify({ format_version: 1, owner: pluginId, locale, messages: { "notes.page.title": "Notes" } });
function rolePackage(change?: (manifest: PluginManifest, files: PackageFiles) => void) {
  return textPackage(undefined, (manifest, files) => {
    Object.assign(manifest, { agent: ROLE_AGENT, prompts: [REVIEWER, CHECKER], ui: { ...manifest.ui, locales: { default: "zh", available: ["zh", "en"], text_prefix: "notes" } } });
    files["locales/zh.json"] = WORDS(manifest.plugin_uuid, "zh"); files["locales/en.json"] = WORDS(manifest.plugin_uuid, "en");
    files["prompts/reviewer.md"] = "逐条审阅。"; files["prompts/checker.md"] = "逐项核对。";
    change?.(manifest, files);
  });
}

test("RAC-2636 S-105 a code package carries its declared prompts, a child role's among them, as package files", () => {
  const read = readCodePackage(rolePackage().payload);
  assert.deepEqual(read.promptBodies, { reviewer: "逐条审阅。", checker: "逐项核对。" });
});

test("RAC-2636 X-3 an empty prompt body is the author's choice: the package is read with it, not refused (decision 70: no refusing an unfinished draft)", () => {
  const read = readCodePackage(rolePackage((_manifest, files) => { files["prompts/reviewer.md"] = " \n"; }).payload);
  assert.equal(read.promptBodies.reviewer, "");
});

for (const [label, change, problem] of [
  ["a declared prompt with no body", (files: PackageFiles) => { delete files["prompts/reviewer.md"]; },
    { path: "prompts/reviewer.md", reason: "Prompt reviewer: not found in the package" }],
  ["a child role's prompt with no body", (files: PackageFiles) => { delete files["prompts/checker.md"]; },
    { path: "prompts/checker.md", reason: "Prompt checker: not found in the package" }],
  ["a body that is not UTF-8", (files: PackageFiles) => { files["prompts/reviewer.md"] = "�"; },
    { path: "prompts/reviewer.md", reason: "Prompt reviewer: the text is not UTF-8" }],
] as const) {
  test(`RAC-2636 S-105 a code package with ${label} is refused naming the prompt and the file, before any install effect`, async () => {
    const { payload } = rolePackage((_manifest, files) => change(files));
    if (label.includes("UTF-8")) payload.files.find(file => file.path === "prompts/reviewer.md")!.content_base64 = Buffer.from([0xff, 0xfe, 0x41]).toString("base64");
    assert.deepEqual(refusalOf(() => readCodePackage(payload)).problems, [problem]);
    const h = await previewHarness();
    try { await assert.rejects(h.service.preview({ bundle: rawPackage(payload) }, previewWho), declarationRefusal(/Prompt /)); h.unchanged(); } finally { await h.close(); }
  });
}

test("RAC-2636 S-84 a prompt file no declaration names is outside the package format and refused", () => {
  const { payload } = rolePackage((_manifest, files) => { files["prompts/stray.md"] = "没人声明的正文。"; files["prompts/reviewer.en.md"] = "A second body."; });
  assert.deepEqual(refusalOf(() => readCodePackage(payload)).problems, ["prompts/reviewer.en.md", "prompts/stray.md"].map(path => ({ path, reason: "插件包的格式里没有这个文件" })));
});
