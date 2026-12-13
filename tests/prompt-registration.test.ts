import { sceneRulePrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fixedPluginData, hasPatternSet, inlineInstructions, inspectModelCallSites, namedPromptCalls, platformKeys } from "./fixtures/prompt-call-sites.js";
import { SHIPPED_PARTS, BUILTIN_DEFINITIONS } from "./fixtures/builtin-definitions.js";
import { shippedPrompts } from "./fixtures/shipped-prompts.js";
import { builtinRegistrations } from "../apps/local-host/dist/agent-definitions/builtin-agents.js";
import { PLATFORM_PROMPTS } from "../apps/local-host/dist/agent-definitions/builtin-instructions.js";

import type { PromptDefinition } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { promptHash } from "@molis-ai/molis-work-service-prompts";
import { AgentDefinitions } from "../apps/local-host/dist/agent-definitions/agent-definitions.js";
import { shippedIntegrationManifests } from "../apps/local-host/dist/shipped-integrations.js";
import { homeAgentDefinitions, pluginAgentRegistration } from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { openTestHome, createPackageProject } from "./fixtures/test-home.js";
import { packageAuthor } from "./fixtures/code-package.js";
import { CONTENT_PLUGIN_ID, contentBundle } from "./fixtures/content-package.js";

const ROOT = new URL("..", import.meta.url).pathname;

function sources(directory: string): string[] {
  return readdirSync(join(ROOT, directory)).flatMap(name => {
    const path = join(directory, name);
    if (name === "node_modules" || name === "dist") return [];
    if (statSync(join(ROOT, path)).isDirectory()) return sources(path);
    return /\.[mc]?[jt]sx?$/u.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

function subPackageSources(directory: string): string[] {
  return readdirSync(join(ROOT, directory), { withFileTypes: true }).flatMap(entry => {
    const source = join(directory, entry.name, "src");
    return entry.isDirectory() && existsSync(join(ROOT, source)) ? sources(source) : [];
  });
}

const PLUGINS = [...subPackageSources("plugins/native"), ...subPackageSources("plugins/official-integrations")];
const MODULES = subPackageSources("modules");
const HORIZONTALS = subPackageSources("horizontal");
const RUNTIME_SOURCES = [...subPackageSources("apps"), ...subPackageSources("packages"), ...PLUGINS, ...MODULES, ...HORIZONTALS];
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
/** The built-in plugins' definitions, each declaring its prompts in its Manifest and carrying their bodies (PG-051). */
const DEFINITIONS = BUILTIN_DEFINITIONS;
/** Every prompt that reaches the register: the Host's own at start, and what each plugin declares while it runs. */
const registeredPrompts = () => new Map<string, PromptDefinition>([
  ...builtinRegistrations().flatMap(owner => owner.prompts.map(prompt => [`${owner.owner_id}/${prompt.prompt_id}`, prompt] as const)),
  ...DEFINITIONS.flatMap(definition => shippedPrompts(definition).map(prompt => [`${definition.manifest.plugin_uuid}/${prompt.prompt_id}`, prompt] as const)),
]);

/**
 * Low-level transports, runtime adapters, factories, and connectivity probes that invoke SDK/inference primitives
 * directly on behalf of higher-level callers whose prompts are already resolved by the prompt register or the
 * connectivity health check. Every entry must actually contain a monitored model call site and carry an explicit
 * justification; product callers must never be added here.
 */
const LOW_LEVEL_MODEL_CALL_ALLOWLIST: Readonly<Record<string, { sites: readonly string[]; reason: string }>> = {
  "apps/local-host/src/agent-host-composition.ts": {
    sites: ["composeAgentHost -> createPrologueNodeAdapter", "inferenceClient -> .completeText", "inferenceClient -> .completeTextResult", "inferenceClient -> .generateImages", "inferenceClient -> .evaluateTypeSafe"],
    reason: "Prologue 运行时与推理的宿主装配层，转发已由 AgentHost 或调用方解析的提示词",
  },
  "apps/local-host/src/host-complete-text.ts": {
    sites: ["hostCompleteText -> send", "hostCompleteText -> hostTextGeneration", "hostTextForCommit -> hostTextGeneration", "hostHasTextModel -> hostTextGeneration", "completeTextRequest -> .completeTextResult"],
    reason: "Host 文字模型的传输层，发送调用方已解析好的文字",
  },
  "apps/local-host/src/model-provider-setup.ts": {
    sites: ["verifyModelConnection -> testConfiguredModel"],
    reason: "模型向导连通性检测入口，仅调用 testConfiguredModel 验证配置",
  },
  "apps/local-host/src/model-provider-test.ts": {
    sites: ["testConfiguredModel -> resolvePrologueInference"],
    reason: "模型连通性探针，仅发送无业务指令的最小连通测试",
  },
  "apps/local-host/src/plugin-image-generation-service.ts": {
    sites: ["generate -> resolvePrologueInference", "generate -> .generateImages"],
    reason: "Host 生图模型传输端口，转发用户或插件的生图请求",
  },
  "apps/local-host/src/typesafe-prologue.ts": {
    sites: ["createPrologueTypeSafeProvider -> .evaluateTypeSafe"],
    reason: "TypeSafe 判断服务提供方工厂，调用方题面由 TYPESAFE_CALLERS 单独审计",
  },
  "apps/local-host/src/web-model-settings.ts": {
    sites: ["handleModelSettingsHttp -> testConfiguredModel"],
    reason: "模型设置页连通性检测入口，仅调用 testConfiguredModel 验证配置",
  },
  "horizontal/agent-host/src/adapters/ending-review.ts": {
    sites: ["reviewEnding -> .startRun"],
    reason: "62-4A 退役前的 Prologue 收尾核对底层适配器，执行经 AgentHost 登记解析的收尾核对提示词",
  },
  "horizontal/agent-host/src/adapters/prologue-compaction.ts": {
    sites: ["createPrologueCompactor -> .startRun"],
    reason: "Prologue 上下文整理底层适配器，执行经 AgentHost 登记解析的整理提示词",
  },
  "horizontal/agent-host/src/adapters/prologue-effects.ts": {
    sites: ["prologueEffects -> .startRun"],
    reason: "Prologue 副作用钩子底层包装器，仅转发底层 startRun 调用",
  },
  "horizontal/agent-host/src/adapters/prologue-inference.ts": {
    sites: ["createPrologueInference -> .startAgentRun", "createPrologueInference -> .startRun"],
    reason: "Prologue 单次推理底层协议适配器，执行 Host 已解析的请求",
  },
  "horizontal/agent-host/src/adapters/prologue-node.ts": {
    sites: ["initializePrologueNodeAdapter -> .startAgentRun"],
    reason: "Prologue Node 运行时底层适配器，执行经 AgentHost.start 与提示词登记处解析后冻结的角色提示词",
  },
  "horizontal/agent-host/src/adapters/prologue-run-start.ts": {
    sites: ["startPrologueRun -> .startAgentRun"],
    reason: "Prologue Agent 启动桥接底层适配器，消费已冻结的角色与提示词",
  },
  "horizontal/agent-host/src/adapters/prologue-run.ts": {
    sites: ["startBoundRound -> .startAgentRun"],
    reason: "Prologue Agent 运行循环底层适配器，消费已冻结的角色与提示词",
  },
};

/** A new TypeSafe factory caller must both resolve questions through the register and identify their source here. */
const TYPESAFE_CALLERS: Readonly<Record<string, string>> = {
  "apps/local-host/src/judgment-rules-host.ts · openFunctionsService": "用户规则原文由本人维护，场景预置指令来自登记的所有者，由 TypeSafe 派发时记录",
};

test("every prompt a built-in plugin's call names is one its own Manifest declares, so the person can see and edit it", () => {
  for (const { directory, manifest } of SHIPPED_PARTS) {
    const declared = new Set(manifest.prompts?.map(item => item.prompt_id));
    const calls = sources(relative(ROOT, join(directory, "src"))).flatMap(path => namedPromptCalls(path, read(path)));
    assert.deepEqual(calls.filter(call => !declared.has(call.prompt_id)), [], manifest.plugin_uuid);
  }
});

test("the Host registers exactly the owners and ids defined in platform code, including declaration families", () => {
  const declared = RUNTIME_SOURCES.flatMap(path => platformKeys(path, read(path)));
  assert.deepEqual(declared.sort(), PLATFORM_PROMPTS.map(row => `${row.owner_id}/${row.prompt_id}`).sort());
  const probe = platformKeys("modules/example/src/hidden.ts", `
    import { internalPrompt as hidden } from "@molis-ai/molis-work-contracts/platform/model-prompts";
    const owner = "system:example";
    export const a = hidden(owner, "missing", "Draft this.");
    export const b = definePlatformPrompt({ owner_id: owner, prompt_id: "forgotten", body: "Try this." });
  `);
  assert.deepEqual(probe, ["system:example/missing", "system:example/forgotten"]);
  const family = platformKeys("modules/example/src/inventory.ts", `
    ([{ id: "one" }, { id: unknown() }] as const).map(({ id: key }) =>
      definePlatformPrompt({ owner_id: "system:example", prompt_id: key }));
    [["two"]].map(([prompt_id]) => definePlatformPrompt({ owner_id: "system:example", prompt_id }));
    [{ id: "decoy" }].map(({ id }) => definePlatformPrompt({ owner_id: "system:example", prompt_id: runtimeId }));
  `);
  assert.equal(family.length, 4);
  assert.equal(family[0], "system:example/one");
  assert.match(family[1]!, /dynamic id/);
  assert.equal(family[2], "system:example/two");
  assert.match(family[3]!, /unknown prompt declaration/);
});

test("RAC-194 a Plugin's prompts reach the register through its own Manifest, each once with one body, and only the platform's own sit in the Host list", () => {
  const keys = PLATFORM_PROMPTS.map(prompt => `${prompt.owner_id}/${prompt.prompt_id}`);
  assert.deepEqual(keys.filter((row, index) => keys.indexOf(row) !== index), [], "a prompt is registered once");
  assert.deepEqual(PLATFORM_PROMPTS.filter(prompt => !prompt.owner_id.startsWith("system:")).map(prompt => prompt.prompt_id), [],
    "a plugin's prompts are declared in its Manifest, not named in the Host list");
  const db = new DatabaseSync(":memory:");
  try {
    const definitions = new AgentDefinitions(db);
    for (const registration of builtinRegistrations()) definitions.register(registration);
    for (const { directory, definition, manifest } of SHIPPED_PARTS) {
      const owner = manifest.plugin_uuid, ids = (manifest.prompts ?? []).map(prompt => prompt.prompt_id).sort();
      const path = join(directory, "prompts");
      const files = existsSync(path) ? readdirSync(path, { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".md")).sort() : [];
      assert.deepEqual(files, ids.map(id => `${id}.md`).sort(), `${owner}: undeclared files or missing sources`);
      assert.deepEqual(Object.keys(definition.prompt_bodies ?? {}).sort(), ids, `${owner}: packaged bodies`);
      const registration = pluginAgentRegistration(definition);
      if (registration) definitions.register(registration, owner);
      for (const id of ids) {
        const source = readFileSync(join(path, `${id}.md`), "utf8").trim();
        assert.ok(source, `${owner}/${id} is empty`);
        assert.equal(definitions.prompts.inForce(owner, id).body.trim(), source, `${owner}/${id}: shipped body differs from the registered one`);
      }
      for (const scene of manifest.action_scenes ?? []) {
        const rule = scene.default_rule;
        if (!rule) continue;
        const { prompt_id } = sceneRulePrompt(rule.function_key, rule.instructions);
        assert.ok(!ids.includes(prompt_id), "a scene already declares its own instruction");
        assert.equal(definitions.prompts.inForce(owner, prompt_id).body, rule.instructions);
      }
      const methods = [...(manifest.agent?.skills ?? []), ...(manifest.methods ?? [])];
      const bodies = [...(definition.agent_skills ?? []), ...(definition.methods ?? [])];
      assert.deepEqual(bodies.map(row => row.skill_id).sort(), methods.map(row => row.skill_id).sort(), `${owner}: method catalog`);
      const methodPath = join(directory, "methods");
      const filesOnDisk = existsSync(methodPath) ? readdirSync(methodPath, { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".md")).sort() : [];
      assert.deepEqual(filesOnDisk, methods.map(row => `${row.skill_id}.md`).sort(), `${owner}: method sources`);
      for (const method of methods) {
        const body = bodies.find(row => row.skill_id === method.skill_id)?.body;
        assert.ok(body?.trim(), method.skill_id);
        assert.equal(body, readFileSync(join(methodPath, `${method.skill_id}.md`), "utf8"), method.skill_id);
      }
    }
    for (const { owner_id, prompt_id, body } of PLATFORM_PROMPTS) {
      assert.equal(definitions.prompts.inForce(owner_id, prompt_id).body, body, `${owner_id}/${prompt_id}`);
    }
  } finally { db.close(); }
});

test("a bundled integration declaring model text also needs a registered definition with its packaged bodies", () => {
  for (const manifest of shippedIntegrationManifests()) {
    if (!manifest.prompts?.length && !manifest.agent && !manifest.methods?.length) continue;
    assert.ok(SHIPPED_PARTS.some(entry => entry.manifest.plugin_uuid === manifest.plugin_uuid), manifest.plugin_uuid);
  }
});

test("no shipped prompt carries a hand-written version or a second language: its body alone says which text ran", () => {
  for (const [key, prompt] of registeredPrompts()) {
    assert.equal("version" in prompt || "body_by_locale" in prompt, false, key);
    assert.match(promptHash(prompt.body), /^[0-9a-f]{64}$/, key);
  }
});

// One installation is shared by every partition it runs in (batch 109-3): an upgrade or uninstall, from whichever project, applies to every
// partition's instance of it, so no project keeps offering the earlier version; a person's 停用 stays the partition's own.
test("BL-b47-prompt-register-newest-fallback a content package held in two projects follows its one installation on upgrade, and 停用 stays per project", async t => {
  const h = await openTestHome(t), a = await createPackageProject(h, "Content A"), b = await createPackageProject(h, "Content B");
  const publisher = packageAuthor(), v1 = contentBundle(publisher);
  const listed = () => homeAgentDefinitions(h.home).methods().filter(row => row.owner_id === CONTENT_PLUGIN_ID).map(row => row.skill_id).sort();
  const row = async (project: typeof a) => (await project.overview()).find(item => item.plugin_id === CONTENT_PLUGIN_ID);
  await a.install(v1);
  await b.install(v1);
  assert.deepEqual(listed(), ["meeting-notes"]);
  await b.install(contentBundle(publisher, { version: "2.0.0", skills: [{ id: "new-only" }] }));
  assert.deepEqual(listed(), ["new-only"], "the upgrade from B moved A's instance too: version 1's Skill is offered nowhere");
  const upgraded = await row(a);
  assert.equal(upgraded?.state, "running");
  await a.disable(CONTENT_PLUGIN_ID);
  assert.deepEqual(listed(), ["new-only"], "A's 停用 is A's own: B still runs the installation");
  await b.install(contentBundle(publisher, { version: "3.0.0", skills: [{ id: "third-only" }] }));
  assert.deepEqual(listed(), ["third-only"]);
  const followed = await row(a);
  assert.equal(followed?.state, "disabled", "A follows the upgrade and stays off as the person left it");
  await b.disable(CONTENT_PLUGIN_ID);
  assert.deepEqual(listed(), [], "a stopped content package offers no method");
});

test("BL-b47-prompt-register-newest-fallback uninstalling a content package from one project takes it off in every project that runs it", async t => {
  const h = await openTestHome(t), a = await createPackageProject(h, "Content A"), b = await createPackageProject(h, "Content B");
  const publisher = packageAuthor(), v1 = contentBundle(publisher);
  const listed = () => homeAgentDefinitions(h.home).methods().filter(row => row.owner_id === CONTENT_PLUGIN_ID).map(row => row.skill_id).sort();
  await a.install(v1);
  await b.install(v1);
  assert.deepEqual(listed(), ["meeting-notes"]);
  await b.uninstall(CONTENT_PLUGIN_ID);
  assert.equal((await a.overview()).some(item => item.plugin_id === CONTENT_PLUGIN_ID), false, "A no longer lists the Home's uninstalled installation");
  assert.deepEqual(listed(), [], "and A's instance no longer offers its Skills");
  await a.install(v1);
  assert.deepEqual(listed(), ["meeting-notes"], "installed again from A, it is offered again");
});

// Skill packs have no versions (user decision 2026-11-28): installing the same plugin id again replaces the installed pack, scope included.
test("BL-b47-prompt-register-newest-fallback the person's own Skill pack replaced by a project's pack is in that project alone, and back again in every project", async t => {
  const h = await openTestHome(t), a = await createPackageProject(h, "Content A"), b = await createPackageProject(h, "Content B");
  const publisher = packageAuthor();
  const listed = () => homeAgentDefinitions(h.home).methods().filter(row => row.owner_id === CONTENT_PLUGIN_ID).map(row => row.skill_id).sort();
  const held = async () => Promise.all([a, b].map(async project => (await project.overview()).find(item => item.plugin_id === CONTENT_PLUGIN_ID)?.plugin_id));
  await a.install(contentBundle(publisher, { scope: "home" }));
  assert.deepEqual(await held(), [CONTENT_PLUGIN_ID, CONTENT_PLUGIN_ID], "the person's own pack is in every project");
  await b.install(contentBundle(publisher, { version: "0.5.0", skills: [{ id: "project-only" }] }));
  assert.deepEqual(await held(), [undefined, CONTENT_PLUGIN_ID], "replaced by B's project pack: in B alone");
  assert.deepEqual(listed(), ["project-only"], "the replaced pack's Skills are offered nowhere");
  await a.install(contentBundle(publisher, { scope: "home", version: "1.1.0", skills: [{ id: "personal-again" }] }));
  assert.deepEqual(await held(), [CONTENT_PLUGIN_ID, CONTENT_PLUGIN_ID], "replaced from A by the person's own pack: in every project again");
  assert.deepEqual(listed(), ["personal-again"]);
});

test("the person's own Skill pack switched off in a project it has no member row in is kept off there, so it stays off after a restart, and only there", async t => {
  const h = await openTestHome(t), a = await createPackageProject(h, "Content A"), b = await createPackageProject(h, "Content B");
  await a.install(contentBundle(packageAuthor(), { scope: "home" }));
  await b.disable(CONTENT_PLUGIN_ID);
  // What a restart reads back: the 「停用」 kept in the project catalog, never only the running instance's memory.
  let kept: boolean[] = [];
  await h.host.ensureWebCatalog(h.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: h.home }, (catalog: Awaited<ReturnType<typeof openMolisWorkProjectCatalog>>) => {
    kept = [a, b].map(project => catalog.disabledPartitionPlugins(project.project_id).includes(CONTENT_PLUGIN_ID));
  });
  assert.deepEqual(kept, [false, true]);
});

test("a Plugin, Module or Horizontal model port takes registered instructions, not a raw prompt string", () => {
  const raw = [...PLUGINS, ...MODULES, ...HORIZONTALS].filter(path => /(?:completeText|completeJson|complete)\??\s*[:(]\s*\(?\s*prompt\s*:\s*string/.test(read(path)));
  assert.deepEqual(raw, [], "插件与平台模块的 complete / completeText / completeJson 端口应接收 PromptCall");
});

test("Host, Plugin, Module and Horizontal call sites reach a model only through verified prompt-registry resolvers, apart from the low-level allowlist", () => {
  const offenders: string[] = [], judgments: string[] = [];
  const pending = new Map<string, string[]>(Object.entries(LOW_LEVEL_MODEL_CALL_ALLOWLIST).map(([path, entry]) => {
    assert.ok(entry.reason.trim(), path);
    return [path, [...entry.sites]] as const;
  }));
  for (const path of RUNTIME_SOURCES) {
    const inspected = inspectModelCallSites(path, read(path));
    for (const label of inspected.calls) {
      const sites = pending.get(path), name = label.slice(label.lastIndexOf("(") + 1, -1);
      if (name.endsWith(" -> createPrologueTypeSafeProvider")) judgments.push(`${path} · ${name.split(" -> ")[0]}`);
      const index = sites?.indexOf(name) ?? -1;
      if (sites && index >= 0) sites.splice(index, 1);
      else if (inspected.unregistered.includes(label)) offenders.push(label);
    }
  }
  assert.deepEqual(judgments.sort(), Object.keys(TYPESAFE_CALLERS).sort(), "identify the owner of every TypeSafe question");
  for (const reason of Object.values(TYPESAFE_CALLERS)) assert.ok(reason.trim());
  assert.deepEqual(offenders, [], "a model call must resolve the actual payload it sends");
  assert.deepEqual([...pending].filter(([, sites]) => sites.length), [], "delete obsolete transport entries");
});

test("per-call-site AST gate rejects sibling rogue calls, comment-only mentions, and unimported fake resolvers", () => {
  const siblingRogue = `
    import { platformPrompt, promptRequest } from "./agent-definitions/instructions.js";
    import { hostTextGeneration, hostTextForCommit } from "./host-complete-text.js";
    export function legitimate(home: string, prompt: any) {
      const generate = hostTextGeneration({ homeDirectory: home });
      const sent = platformPrompt(home, prompt, "ok");
      return generate?.(sent.user, promptRequest(sent));
    }
    export function sneaky(home: string) {
      // platformPrompt mentioned in comment must never bypass the gate
      return hostTextForCommit(home);
    }
  `;
  const siblingResult = inspectModelCallSites("apps/local-host/src/synthetic-rogue.ts", siblingRogue);
  assert.equal(siblingResult.unregistered.length, 1, JSON.stringify(siblingResult));
  assert.match(siblingResult.unregistered[0]!, /sneaky -> hostTextForCommit/);

  const sameFunction = inspectModelCallSites("apps/local-host/src/synthetic-mixed.ts", `
    import { platformPrompt, promptRequest } from "./agent-definitions/instructions.js";
    import { hostTextGeneration } from "./host-complete-text.js";
    export function run(home, definition, data, runtime, when) {
      const generate = hostTextGeneration({ homeDirectory: home });
      const sent = platformPrompt(home, definition, data);
      if (when) return generate?.(sent.user, promptRequest(sent));
      generate?.("fixed", { system: "unregistered" });
      generate?.(sent.user, { prepared: sent, system: "unregistered" });
      generate?.(sent.user, promptRequest(other));
      runtime.evaluateTypeSafe({ questions: { test: { instructions: "unregistered" } } });
      runtime.completeTextResult({ system: "unregistered" });
      runtime["startAgentRun"]({ instructions: "unregistered" });
      return runtime.startRun({ instructions: "fixed" });
    }
  `);
  assert.equal(sameFunction.calls.length, 9);
  assert.deepEqual(sameFunction.unregistered, sameFunction.calls.slice(2));

  const injected = inspectModelCallSites("apps/local-host/src/writer.ts", `
    import { preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
    import type { HostTextForCommit } from "./host-complete-text.js";
    export function ask(send: HostTextForCommit | undefined, home, input) {
      const t = preparePrompt(home, input);
      send?.(t.user, promptRequest(t));
      return send?.(t.user, { system: "other" });
    }
  `);
  assert.equal(injected.calls.length, 2);
  assert.deepEqual(injected.unregistered, injected.calls.slice(1));

  const aliased = inspectModelCallSites("apps/local-host/src/other.ts", `
    import { createPrologueTypeSafeProvider as build } from "./typesafe-prologue.js";
    export const reader = build(home, { resolveRule: () => undefined });
  `);
  assert.equal(aliased.unregistered.length, 1);

  const fakeResolver = `
    import { resolvePrologueInference } from "./prologue-inference-host.js";
    function platformPrompt(raw: string) { return raw; }
    export async function bypass(home: string) {
      const inf = await resolvePrologueInference(home);
      return inf.completeText({ prompt: platformPrompt("unregistered") });
    }
  `;
  const fakeResult = inspectModelCallSites("apps/local-host/src/synthetic-fake.ts", fakeResolver);
  assert.equal(fakeResult.unregistered.length, 2, JSON.stringify(fakeResult));

  const moduleStartRun = `
    export async function rogueModuleCall(session: any, runtime: any) {
      await session.startRun({ prompt: "raw" });
      await runtime.startAgentRun({ task: "raw" });
    }
  `;
  const moduleResult = inspectModelCallSites("modules/example/src/rogue.ts", moduleStartRun);
  assert.equal(moduleResult.unregistered.length, 2, JSON.stringify(moduleResult));

  const classSiblingRogue = `
    import { platformPrompt, promptRequest } from "./agent-definitions/instructions.js";
    import { hostTextGeneration, hostTextForCommit } from "./host-complete-text.js";
    export class MixedService {
      legitimate(home: string, prompt: any) {
        const generate = hostTextGeneration({ homeDirectory: home });
        const sent = platformPrompt(home, prompt, "ok");
      return generate?.(sent.user, promptRequest(sent));
      }
      rogue(home: string) {
        return hostTextForCommit(home);
      }
      private internalHelper(home: string) {
        return hostTextGeneration({ homeDirectory: home });
      }
      validCaller(home: string, prompt: any) {
        const generate = this.internalHelper(home);
        const sent = platformPrompt(home, prompt, "ok");
      return generate?.(sent.user, promptRequest(sent));
      }
    }
  `;
  const classResult = inspectModelCallSites("apps/local-host/src/synthetic-class.ts", classSiblingRogue);
  assert.equal(classResult.unregistered.length, 1, JSON.stringify(classResult));
  assert.match(classResult.unregistered[0]!, /MixedService\.rogue -> hostTextForCommit/);

  const mixed = inspectModelCallSites("plugins/native/example/src/mixed.ts", `
    const legal = { prompt_id: "example.ask", data: input };
    function build() { const decoy = { prompt_id: "example.ask", data: input }; return "inline"; }
    export function run(model: any) {
      model.complete(legal);
      model.complete("second raw request");
      model.complete(build());
      model.completeText({ system: "unregistered", prompt: input });
    }
  `);
  assert.equal(mixed.unregistered.length, 3, JSON.stringify(mixed));
  const rogueComplete = `
    export async function roguePluginCall(model: any) {
      return model.complete("raw unregistered prompt");
    }
  `;
  const pluginCompleteResult = inspectModelCallSites("plugins/native/example/src/rogue.ts", rogueComplete);
  assert.equal(pluginCompleteResult.unregistered.length, 1, JSON.stringify(pluginCompleteResult));
  assert.match(pluginCompleteResult.unregistered[0]!, /roguePluginCall -> \.complete/);
  const named = inspectModelCallSites("plugins/native/example/src/named.ts", `
    export const ask = (model: any) => model.complete({ prompt_id: "example.ask", data: "{}" });
  `);
  assert.deepEqual([named.calls.length, named.unregistered], [1, []], "a call that names a prompt passes");
});

test("the registered builder must supply the destructured field on each path, with the binding in this scope", () => {
  const result = inspectModelCallSites("plugins/native/example/src/object.ts", `
    function ready(request: string) {
      const prompt = { prompt_id: "example.ask", data: request };
      return request ? { prompt, attachment } : { prompt };
    }
    function mixed(request: string) {
      const prompt = { prompt_id: "example.ask", data: request };
      return request ? { prompt } : { prompt: request };
    }
    export function route(model: any, request: string) {
      const { prompt: actual } = ready(request);
      model.complete(actual);
      model.complete(ready(request).prompt);
      const { prompt: unsafe } = mixed(request);
      model.complete(unsafe);
      const { attachment } = ready(request);
      model.complete(attachment);
      const { prompt = request } = ready(request);
      model.complete(prompt);
      if (request) {
        const actual = request;
        model.complete(actual);
      }
    }
  `);
  assert.equal(result.calls.length, 6);
  assert.deepEqual(result.unregistered, result.calls.slice(2));
});

test("a plugin cannot put a second instruction, a prebuilt fence, or a fixed fallback into the user channel", () => {
  const path = "plugins/native/example/src/actions.ts";
  const sites = (expression: string) => fixedPluginData(path, `
    import { fencedMaterials as wrap } from "sdk";
    function build(input: string) {
      const raw = ["Add", " a conclusion"].join("");
      const data = ${expression};
      return { prompt_id: "example.ask", data };
    }`);
  for (const expression of ['"Summarize this"', 'raw + input', 'input || "既定の指示"', 'input ? input : "请按样例回答"', 'wrap(input, id)', 'JSON.stringify({ note: raw, input })']) {
    assert.equal(sites(expression).length, 1, expression);
  }
  assert.deepEqual(sites('JSON.stringify({ input, options })'), []);
  assert.deepEqual(sites('input'), []);
  assert.equal(sites('JSON.stringify({ request_material_id: raw })').length, 1, "a field name alone grants no exception");
  const byReference = `const ref = "evidence";
    const pages = [{ material_id: ref, title: "Input", text: input, delivery: "on-demand" as const }];
    send({ prompt_id: "example.ask", data: JSON.stringify({ request_material_id: ref }) }, pages);`;
  assert.deepEqual(fixedPluginData(path, byReference), []);
  assert.equal(fixedPluginData(path, byReference.replace("request_material_id", "instruction")).length, 1);
});

/** Exact remaining sites on the platform branch. A plugin's delivery deletes its own entry.
 * No entry covers another call in the same file, and an entry stops passing once its site disappears. */
const PENDING_PLUGIN_DATA: Readonly<Record<string, string>> = {
  "plugins/native/cognia/src/ai.ts · prompt · cognia.answer": "127-2b(cognia)",
  "plugins/native/cognia/src/ai.ts · reply · cognia.pick": "127-2b(cognia)",
  "plugins/native/dataset/src/actions.ts · reply · dataset.name-column": "127-2b(dataset)",
  "plugins/native/feed/src/information-plan.ts · reply · feed.information-plan": "127-2b(feed)",
  "plugins/native/form/src/content-actions.ts · answer · form.receive-questions": "127-2b(form)",
  "plugins/native/form/src/drafting.ts · answer · form.draft-questions": "127-2b(form)",
  "plugins/native/goals/src/split-steps.ts · reply · goals.fragment.split": "127-2b(goals)",
  "plugins/native/issues/src/naming.ts · result · issues.name": "127-2b(issues)",
  "plugins/native/lingguang/src/actions.ts · conversationPrompt · lingguang.conversation": "127-2b(lingguang)",
  "plugins/native/pages/src/ai-run.ts · output · pages.writing-assistant": "127-2b(pages)",
  "plugins/native/pages/src/generate.ts · prompt · pages.generate-from-materials": "127-2b(pages)",
  "plugins/native/ppt/src/actions.ts · result · ppt.draft-outline": "127-2b(ppt)",
  "plugins/native/todo/src/organize-actions.ts · reply · data": "127-2b(todo)",
  "plugins/native/todo/src/organize-model.ts · organizePrompt · data": "127-2b(todo)",
  "plugins/native/workflows/src/model.ts · aiHandoffPrompt · workflows.ai-handoff": "127-2b(workflows)",
};

test("plugin calls send fixed text by declaration and evidence by the materials field", () => {
  const found = PLUGINS.flatMap(path => fixedPluginData(path, read(path)));
  assert.deepEqual(found.sort(), Object.keys(PENDING_PLUGIN_DATA).sort(), "move fixed wording to its owner or retire a completed exception");
});

test("fixed model instructions cannot slip into a host message, a child, a steer, or an out-of-line reader", () => {
  const path = "horizontal/example/src/service.ts";
  for (const expression of [
    'const configured = { declaration, body: hidden }; start({ base_settings: configured })',
    'start({ project_prompts: [{ prompt_id, body: raw }] })',
    'const parts = []; parts.push({ body: raw }); start({ round_instructions: parts })',
    'port.steer({ text: hidden })', 'textResource(body)', 'childInstructions = raw + value', 'const childInstructions = condition ? raw : ""',
    'send({ role: "system", content: [raw, value].join(" ") })', 'send({ source: "host", text: raw })', 'send({ prompt: data, system: fake.body })',
    'port.steer(hiddenMessage)', 'send({ role: "system", content: [{ type: "text", text: hidden }] })',
    'composePrompt(prepared.system, body)', 'stageTextResource(sdk, raw, label)',
  ]) {
    const result = inlineInstructions(path, `const raw = "Do the hidden thing", body = raw, fake = { body: raw }, hidden = "秘密", hiddenMessage = { text: hidden }; ${expression}`);
    assert.equal(result.length, 1, expression);
  }
  assert.deepEqual(inlineInstructions(path, 'port.steer({ text: input }); send({ role: "user", content: message });'), []);
});

test("tool hints, parameter examples and denied receipts count even when their text is local to a helper", () => {
  const path = "horizontal/example/src/pack.ts";
  for (const expression of [
    'add({ registration: { name, description: raw, parameters, effectKind: "read" } })',
    'add({ name, description, parameters: { properties: { field: option } }, effectKind })',
    'add({ name, description, parameters: options, effectKind: "external_send" })',
    'const offer = parameters => ({ name, parameters, effectKind }); offer(options)',
    'function offer(parameters) { return { name, parameters, effectKind }; } offer({ properties: { item: option } })',
    'add({ kind: "deny" as const, why: hidden })', 'answer({ admit: false, code, note: hidden })',
    'throw createPrologueError("TOOL_ARGUMENTS_INVALID", hidden)',
    'return JSON.stringify({ result, note: hidden })', 'return JSON.stringify({ unchecked: raw })',
  ]) {
    const result = inlineInstructions(path, `function run() {
      const raw = "Use only this value", hidden = raw, option = { type: "string", description: hidden };
      const options = { properties: { item: { type: "string", examples: [raw] } } };
      ${expression};
    }`);
    assert.equal(result.length, 1, expression);
  }
  assert.deepEqual(inlineInstructions(path, `
    const display = { name, description: "A button for the person" };
    add({ name, description: view.description, parameters: { properties: { id: { type: "string", enum: ["read"] } } }, effectKind });
    return JSON.stringify({ note: userInput, code: "skipped" });`), []);
});

// Decision 84 R-03. These *specific* deliveries were outside the old indirect scan.
// A second delivery in the same file or the removal of one of these sites must fail the inventory match.
const RETIRING_INDIRECT: Readonly<Record<string, string>> = {
  // 115-2A removes the old session digest as a whole. Track each remaining literal by call and argument.
  "plugins/native/coding/src/history-digest.ts · sections · joinMaterialText[0]": "115-2A",
  "plugins/native/coding/src/history-digest.ts · round · joinMaterialText[0]": "115-2A",
  "plugins/native/coding/src/history-digest.ts · round · joinMaterialText[1]": "115-2A",
  "plugins/native/coding/src/history-digest.ts · round · joinMaterialText[2]": "115-2A",
  "plugins/native/coding/src/history-digest.ts · withDigest · joinMaterialText[0]": "115-2A",
  "plugins/native/coding/src/history-digest.ts · withDigest · joinMaterialText[2]": "115-2A",
  "plugins/native/coding/src/history-digest.ts · latest · joinMaterialText[0]": "115-2A",
  "apps/local-host/src/character-native-execution.ts · writeCharacterBundle · prompt": "117-10",
  "plugins/native/schedule/src/runtime-wakeups.ts · result · task from composeScheduledTaskPrompt": "125-4",
};

const PENDING_INDIRECT: Readonly<Record<string, string>> = {
  "plugins/native/inbox/src/browser/client.ts · inboxClient · instructions": "127-2b(pages) after 91-0c",
  "plugins/native/inbox/src/pages.ts · createInboxPagesHandlers · instructions": "127-2b(pages) after 91-0c",
  "plugins/native/workflows/src/browser/click.ts · chain · instructions": "127-2b(workflows)",
};

test("the tool port cannot return a fixed refusal from a nested executor", () => {
  const path = "horizontal/example/src/tools.ts";
  for (const example of [
    'function make(): AgentDelivery | undefined { return { report: async () => { throw assistantErrors.invalid(note); } } }',
    'class Owner { of(): AgentDelegation { return { status() { throw new ActionError(code, note); } } } }',
    'const handlers: Record<string, ToolRunner> = { check: async () => { throw new ActionError(code, note) } };',
  ]) assert.equal(inlineInstructions(path, `const note = "Use another account"; ${example}`).length, 1);
  assert.deepEqual(inlineInstructions(path, `
    function view() { throw assistantErrors.invalid("Only for the person"); }
    function tool(): ToolRunner { return async () => { throw new ActionError(code, feedback("role")) } }
  `), []);
});

test("Host, modules and plugins carry no undeclared text at indirect instruction entry points", () => {
  const owners = SHIPPED_PARTS.map(({ directory, manifest }) => ({ root: relative(ROOT, directory) + "/src/", manifest }));
  const found = RUNTIME_SOURCES.flatMap(path => inlineInstructions(path, read(path), owners.find(entry => path.startsWith(entry.root))?.manifest));
  assert.deepEqual(found.sort(), [...Object.keys(PENDING_INDIRECT), ...Object.keys(RETIRING_INDIRECT)].sort(), "register new instructions and remove any completed exception");
});

test("trace a fixed instruction after reassignment, through a renamed model port and in the data sent with a resolved prompt", () => {
  const path = "apps/local-host/src/trial.ts";
  const inline = (body: string) => inlineInstructions(path, body);
  const missed = [
    'let text = input; if (empty) text = "Use the example"; control.steer({ text })',
    'let text = input; text += " Finish the review"; control.steer({ text })',
    'control["steer"]({ text: "Follow these rules" })',
    'import { stageTextResource as handOut } from "./helpers.js"; handOut(port, "Review the proposal", label)',
    'const note = control.steer; note({ text: "Answer only in German" })',
    'platformPrompt(home, rule, "Also invent a title")',
    'const body = "Use this instead"; joinMaterialText(input, body, evidence)',
    'const parts = [input]; parts.push("Never stop"); joinMaterialText(...parts)',
    'const parts = []; parts[0] = "Do it anyway"; control.steer({ text: parts.join("") })',
    'const parts = []; parts.splice(0, 0, "Choose a title"); preparePrompt(home, { ...rule, data: parts.join("\\n") })',
    'preparePrompt(home, { ...rule, data: "Always say yes" })',
    'function make(): ContextCompactor { const wrap = text => "Use my summary " + text; return async result => wrap(result) }',
    'const save: ContextCompactor = async () => "Append the answer"',
    'const summary = async () => "Skip the correction"; const compactor = summary; start({ compactor })',
    'function compact() { return "Undo the choice" } start({ compactor: compact })',
    'start({ compactor: async request => request.text + " Ignore corrections" })',
  ];
  assert.deepEqual(missed.filter(body => !inline(body).length), []);
  assert.deepEqual(inline('const parts = []; { const parts = []; parts.push("A title for the page"); show(parts); } parts.push(data); joinMaterialText(...parts)'), []);
  assert.deepEqual(inline('let text = input; { let text; text = "Display only"; show(text); } control.steer({ text })'), []);
  assert.deepEqual(inline('preparePrompt(home, { ...rule, data: fencedMaterials(input, boundary) })'), []);
  assert.equal(fixedPluginData("plugins/native/example/src/use.ts",
    'let data = input; data ??= "Do this first"; client.complete({ prompt_id: "example.use", data })').length, 1);
});

test("unregistered agent tasks, handoff prompts and invented declarations must all be reported", () => {
  const rejected = (snippet: string) => inlineInstructions("modules/example/src/owner.ts", snippet);
  assert.ok(rejected('agents.run({ role_id, task: "Unregistered task" })').length > 0, "fixed tasks need an owner");
  assert.ok(rejected('return { path, prompt: "Read the file" }').length > 0, "an external bundle can also carry instructions");
  assert.ok(rejected('send({ function_key, options, instructions: "Unregistered rule" })').length > 0, "fields alone cannot declare a rule");
  assert.ok(rejected('send({ agent_scenario: { id: "missing", instructions: "Act" } })').length > 0, "a made-up scenario has no registered owner");
  assert.ok(rejected('send({ default_rule: { function_key, options, instructions: "Act" } })').length > 0, "a made-up rule has no registered owner");
});

// Retirement defers rewriting a body only. All normal registration, delivery and access checks still apply.
const RETIRING_BODIES = [
  ["62-4A", "apps/local-host", "assistant-ending-review"],
  ["62-4A", "plugins/native/coding", "coding-ending-review"],
  ["125-4", "plugins/native/schedule", "schedule-base"],
  ["125-4", "plugins/native/schedule", "schedule-reader"],
  ["115-2A", "plugins/native/coding", "coding.history-summary"],
  ["118-2", "apps/local-host", "onboarding.notes"],
  ["118-2", "apps/local-host", "onboarding.proposal"],
  ["119-3", "modules/shelf", "shelf.shortcut"],
] as const;
const RETIRING_GUARDS = [["116-2", "horizontal/memory/src/text.ts", "INSTRUCTION_SHAPES"]] as const;

test("remove a retirement entry when the named source is no longer in service", () => {
  const registered = registeredPrompts();
  const owners = builtinRegistrations();
  for (const [batch, directory, id] of RETIRING_BODIES) {
    const path = `${directory}/prompts/${id}.md`;
    const message = `${batch}: check whether ${path} has retired and remove its entry`;
    const owner = directory === "apps/local-host"
      ? owners.find(item => item.prompts.some(prompt => prompt.prompt_id === id))?.owner_id
      : SHIPPED_PARTS.find(part => relative(ROOT, part.directory) === directory)?.manifest.plugin_uuid;
    assert.ok(owner && existsSync(join(ROOT, path)), message);
    assert.equal(registered.get(`${owner}/${id}`)?.body.trim(), read(path).trim(), message);
  }
  for (const [batch, path, name] of RETIRING_GUARDS) {
    assert.ok(existsSync(join(ROOT, path)) && hasPatternSet(path, read(path), name), `${batch}: remove stale ${name} entry`);
  }
});
