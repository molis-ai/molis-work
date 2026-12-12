import { sceneRulePrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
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
    sites: ["hostCompleteText -> hostTextGeneration", "hostTextForCommit -> hostTextGeneration", "hostHasTextModel -> hostTextGeneration", "completeTextRequest -> .completeTextResult"],
    reason: "Host 文字模型的传输层，发送调用方已解析好的文字",
  },
  "apps/local-host/src/model-provider-setup.ts": {
    sites: ["verifyModelConnection -> testConfiguredModel"],
    reason: "模型向导连通性检测入口，仅调用 testConfiguredModel 验证配置",
  },
  "apps/local-host/src/model-provider-test.ts": {
    sites: ["testConfiguredModel -> resolvePrologueInference"],
    reason: "模型连通性探针（role.model-check@1，prompts: []），仅发送无业务指令的最小连通测试",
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

/** Modules that only build a TypeSafe provider factory and hand it to callers audited in `TYPESAFE_CALLERS`. */
const TYPESAFE_FACTORIES = new Set([
  "apps/local-host/src/typesafe-prologue.ts",
]);

/**
 * Runtime files that ask the judgment service (TypeSafe) through `createPrologueTypeSafeProvider`, which the direct-call pattern below
 * cannot see, each with where its questions come from. A new file that does is listed with its reason or the test fails.
 */
const TYPESAFE_CALLERS: Readonly<Record<string, string>> = {
  "apps/local-host/src/judgment-rules-host.ts": "用户规则原文由本人维护，场景预置指令来自登记的所有者，由 TypeSafe 派发时记录",
};

function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isNonNullExpression(current)) {
    current = current.expression;
  }
  return current;
}

function literalString(node: ts.Expression | undefined): string | undefined {
  if (!node) return undefined;
  const expr = unwrapExpression(node);
  return ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr) ? expr.text : undefined;
}

function objectProperty(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const property of object.properties) {
    if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && property.name.text === name) {
      return property.initializer;
    }
  }
  return undefined;
}

/** An object naming a prompt and giving its data (`{ prompt_id, data }`): the only thing a text model port takes (`PromptCall`). */
function promptCallObject(node: ts.Node): ts.ObjectLiteralExpression | undefined {
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  const names = node.properties.map(property => property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : "");
  return names.includes("prompt_id") && names.includes("data") ? node : undefined;
}

/** The ids one file's calls name as literals, each with where. */
function namedPromptCalls(path: string): Array<{ where: string; prompt_id: string }> {
  const source = ts.createSourceFile(path, read(path), ts.ScriptTarget.ES2022, true), found: Array<{ where: string; prompt_id: string }> = [];
  const visit = (node: ts.Node) => {
    const call = promptCallObject(node), prompt_id = call && literalString(objectProperty(call, "prompt_id"));
    if (call && prompt_id) found.push({ where: `${path}:${source.getLineAndCharacterOfPosition(call.getStart(source)).line + 1}`, prompt_id });
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ["complete", "completeText", "completeJson"].includes(node.expression.name.text)) {
      const options = node.arguments[1] && unwrapExpression(node.arguments[1]);
      const system = options && ts.isObjectLiteralExpression(options) && objectProperty(options, "system");
      if (system) for (const part of ts.isArrayLiteralExpression(system) ? system.elements : [system]) {
        const id = literalString(part);
        if (id) found.push({ where: `${path}:${source.getLineAndCharacterOfPosition(part.getStart(source)).line + 1}`, prompt_id: id });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test("every prompt a built-in plugin's call names is one its own Manifest declares, so the person can see and edit it", () => {
  for (const { directory, manifest } of SHIPPED_PARTS) {
    const declared = new Set(manifest.prompts?.map(item => item.prompt_id));
    const calls = sources(relative(ROOT, join(directory, "src"))).flatMap(namedPromptCalls);
    assert.deepEqual(calls.filter(call => !declared.has(call.prompt_id)), [], manifest.plugin_uuid);
  }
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
      const files = existsSync(path) ? readdirSync(path, { recursive: true }).filter(name => name.endsWith(".md")).sort() : [];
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
      const filesOnDisk = existsSync(methodPath) ? readdirSync(methodPath, { recursive: true }).filter(name => name.endsWith(".md")).sort() : [];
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

const DIRECT_MODEL_CALLS = new Set([
  "hostCompleteText",
  "hostTextGeneration",
  "hostTextForCommit",
  "resolvePrologueInference",
  "createPrologueNodeAdapter",
  "generateImages",
  "testConfiguredModel",
]);
const METHOD_MODEL_CALLS = new Set([
  "complete",
  "completeText",
  "completeJson",
  "completeTextResult",
  "evaluateTypeSafe",
  "generateImages",
  "startRun",
  "startAgentRun",
]);
const NON_MODEL_COMPLETE_RECEIVERS = new Set([
  "store",
  "journal",
  "delivery",
  "protocol",
  "driver",
  "request",
]);
const INSTRUCTIONS_RESOLVERS = new Set([
  "homePrompts",
  "preparePrompt",
  "platformPrompt",
  "materialPrompt",
]);
const INSTRUCTIONS_OWNER_MODULE = join(ROOT, "apps/local-host/src/agent-definitions/instructions.js");

interface ModelCallSite {
  kind: string;
  line: number;
  named?: boolean;
}

interface CallableUnit {
  id: string;
  exported: boolean;
  modelCalls: ModelCallSite[];
  callsRegistryResolver: boolean;
  calledLocalUnits: Set<string>;
}

function isExportedStatement(statement: ts.Statement): boolean {
  if (!ts.canHaveModifiers(statement)) return false;
  return Boolean(ts.getModifiers(statement)?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword));
}

function collectLocalBindingNames(node: ts.Node, out: Set<string>): void {
  if (ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
    if (node.name && ts.isIdentifier(node.name)) {
      out.add(node.name.text);
    }
  }
  ts.forEachChild(node, child => collectLocalBindingNames(child, out));
}

/** Check the returned value, not an unrelated declaration somewhere in the same function. */
function buildsPrompt(node: ts.Node): boolean {
  if (ts.isVariableDeclaration(node)) return !!node.initializer && buildsPrompt(unwrapExpression(node.initializer));
  const result = (value: ts.Expression): boolean => {
    const item = unwrapExpression(value);
    return ts.isConditionalExpression(item) ? result(item.whenTrue) && result(item.whenFalse) : !!promptCallObject(item);
  };
  if (!ts.isFunctionDeclaration(node) && !ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) return ts.isExpression(node) && result(node);
  if (!node.body) return false;
  if (!ts.isBlock(node.body)) return result(node.body);
  const returns: ts.ReturnStatement[] = [];
  const collect = (child: ts.Node) => {
    if (ts.isFunctionLike(child)) return;
    if (ts.isReturnStatement(child)) returns.push(child);
    else ts.forEachChild(child, collect);
  };
  collect(node.body);
  return returns.length > 0 && returns.every(row => row.expression && result(row.expression));
}

const promptHelperCache = new Map<string, boolean>();
function exportsPromptHelper(filePath: string, exportName: string): boolean {
  const cacheKey = `${filePath}#${exportName}`, cached = promptHelperCache.get(cacheKey);
  if (cached !== undefined) return cached;
  if (!existsSync(filePath)) return false;
  const source = ts.createSourceFile(filePath, readFileSync(filePath, "utf8"), ts.ScriptTarget.ES2022, true);
  const found = source.statements.filter(isExportedStatement).some(statement =>
    ts.isFunctionDeclaration(statement) ? statement.name?.text === exportName && buildsPrompt(statement)
      : ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration =>
        ts.isIdentifier(declaration.name) && declaration.name.text === exportName && buildsPrompt(declaration)));
  promptHelperCache.set(cacheKey, found);
  return found;
}

function acceptsPromptCallback(path: string, name: string, index: number): boolean {
  if (!existsSync(path)) return false;
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.ES2022, true);
  return file.statements.some(row => {
    if (!ts.isFunctionDeclaration(row) || !isExportedStatement(row) || row.name?.text !== name) return false;
    const callback = row.parameters[index]?.type;
    const parameter = callback && ts.isFunctionTypeNode(callback) ? callback.parameters[0]?.type : undefined;
    return !!parameter && ts.isTypeReferenceNode(parameter) && parameter.typeName.getText(file) === "PromptCall";
  });
}

function isThinTypedModelForwarder(callNode: ts.CallExpression, imported: ReadonlyMap<string, { path: string; name: string }>): boolean {
  if (callNode.arguments.length === 0) return false;
  const firstArg = unwrapExpression(callNode.arguments[0]!);
  if (!ts.isIdentifier(firstArg)) return false;
  let current: ts.Node | undefined = callNode.parent;
  while (current) {
    if (ts.isArrowFunction(current) || ts.isFunctionExpression(current) || ts.isMethodDeclaration(current)) {
      const takesArg = current.parameters.some(param => ts.isIdentifier(param.name) && param.name.text === firstArg.text);
      if (takesArg) {
        const hostProp = ts.isMethodDeclaration(current)
          ? current.name
          : ts.isPropertyAssignment(current.parent) ? current.parent.name : undefined;
        const propName = hostProp && (ts.isIdentifier(hostProp) || ts.isStringLiteral(hostProp)) ? hostProp.text : "";
        const parent = current.parent;
        const argument = ts.isConditionalExpression(parent) ? parent : current;
        const call = argument.parent;
        if (ts.isCallExpression(call) && ts.isIdentifier(call.expression) && ts.isExpression(argument)) {
          const origin = imported.get(call.expression.text);
          if (origin && acceptsPromptCallback(origin.path, origin.name, call.arguments.indexOf(argument))) return true;
        }
        if (propName === "complete" || propName === "completeText" || propName === "completeJson") return true;
      }
    }
    current = current.parent;
  }
  return false;
}

/**
 * Inspect one TypeScript module with the TS AST and return all monitored model call sites together with those whose
 * enclosing callable unit (or every in-file caller of a non-exported private helper) is NOT bound to an imported
 * prompt-registry resolver. Comments, string literals, unimported fake helpers, and a second unregistered function
 * sharing a file with a registered caller can never bypass this check.
 */
function inspectModelCallSites(filePath: string, sourceText: string): { calls: string[]; unregistered: string[] } {
  // Avoid walking the majority of modules twice. The filter includes the method names even on a renamed import.
  if (![...DIRECT_MODEL_CALLS, ...METHOD_MODEL_CALLS].some(name => sourceText.includes(name))) return { calls: [], unregistered: [] };
  const source = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ES2022, true);
  const absFile = join(ROOT, filePath);
  const registryResolvers = new Set<string>();
  const direct = new Map([...DIRECT_MODEL_CALLS].map(name => [name, name]));
  const builders = new Set<string>();
  const constants = new Map<string, ts.Expression[]>();
  const bindings = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isVariableDeclarationList(node.parent)
      && (node.parent.flags & ts.NodeFlags.Const)) {
      const name = node.name.text;
      constants.set(name, [...(constants.get(name) ?? []), node.initializer]);
      if (buildsPrompt(node)) builders.add(name);
    }
    if (ts.isFunctionDeclaration(node) && node.name && buildsPrompt(node)) builders.add(node.name.text);
    ts.forEachChild(node, bindings);
  };
  bindings(source);
  const imported = new Map<string, { path: string; name: string }>();

  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.importClause?.isTypeOnly) continue;
    const named = statement.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    const spec = statement.moduleSpecifier.text;
    const resolved = spec.startsWith(".") ? join(dirname(absFile), spec) : spec;
    for (const element of named.elements) {
      if (element.isTypeOnly) continue;
      const importedName = (element.propertyName ?? element.name).text;
      const localName = element.name.text;
      if (DIRECT_MODEL_CALLS.has(importedName)) direct.set(localName, importedName);
      if (resolved === INSTRUCTIONS_OWNER_MODULE && INSTRUCTIONS_RESOLVERS.has(importedName)) {
        registryResolvers.add(localName);
      } else if (spec.startsWith(".")) {
        imported.set(localName, { path: resolved.replace(/\.js$/u, ".ts"), name: importedName });
      }
    }
  }

  const classMemberName = (member: ts.ClassElement): string | null => {
    if (ts.isConstructorDeclaration(member)) return "constructor";
    if (ts.isClassStaticBlockDeclaration(member)) return "<static>";
    if (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member) || ts.isPropertyDeclaration(member)) {
      const { name } = member;
      if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
      return "<computed>";
    }
    return null;
  };
  const isPrivateMember = (member: ts.ClassElement): boolean => {
    if (ts.canHaveModifiers(member) && ts.getModifiers(member)?.some(mod => mod.kind === ts.SyntaxKind.PrivateKeyword)) return true;
    return (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member) || ts.isPropertyDeclaration(member))
      && ts.isPrivateIdentifier(member.name);
  };

  const unitNodes: Array<{ id: string; exported: boolean; node: ts.Node; className?: string }> = [];
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      unitNodes.push({ id: statement.name.text, exported: isExportedStatement(statement), node: statement });
    } else if (ts.isClassDeclaration(statement)) {
      const className = statement.name?.text ?? "<anonymous-class>";
      const classExported = isExportedStatement(statement);
      for (const member of statement.members) {
        const memberName = classMemberName(member);
        if (!memberName) continue;
        unitNodes.push({ id: `${className}.${memberName}`, exported: classExported && !isPrivateMember(member), node: member, className });
      }
    } else if (ts.isVariableStatement(statement)) {
      const exported = isExportedStatement(statement);
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.initializer) {
          unitNodes.push({ id: declaration.name.text, exported, node: declaration.initializer });
        }
      }
    } else if (!ts.isImportDeclaration(statement) && !ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)) {
      unitNodes.push({ id: "<module>", exported: true, node: statement });
    }
  }

  const knownUnitIds = new Set(unitNodes.map(unit => unit.id).filter(id => id !== "<module>"));
  const units = new Map<string, CallableUnit>();
  const getUnit = (id: string, exported: boolean): CallableUnit => {
    let existing = units.get(id);
    if (!existing) {
      existing = { id, exported, modelCalls: [], callsRegistryResolver: false, calledLocalUnits: new Set() };
      units.set(id, existing);
    } else if (exported) {
      existing.exported = true;
    }
    return existing;
  };

  for (const entry of unitNodes) {
    const unit = getUnit(entry.id, entry.exported);
    const shadowed = new Set<string>();
    if (ts.isFunctionDeclaration(entry.node) || ts.isMethodDeclaration(entry.node) || ts.isGetAccessorDeclaration(entry.node)
      || ts.isSetAccessorDeclaration(entry.node) || ts.isPropertyDeclaration(entry.node)) {
      const unitName = entry.node.name;
      ts.forEachChild(entry.node, child => {
        if (child !== unitName) collectLocalBindingNames(child, shadowed);
      });
    } else {
      collectLocalBindingNames(entry.node, shadowed);
    }

    const named = (argument: ts.Expression | undefined, seen = new Set<string>()): boolean => {
      if (!argument) return false;
      const value = unwrapExpression(argument);
      if (ts.isConditionalExpression(value)) return named(value.whenTrue, seen) && named(value.whenFalse, seen);
      if (ts.isIdentifier(value)) {
        const assignments = constants.get(value.text);
        return !seen.has(value.text) && !!assignments?.length && assignments.every(init => named(init, new Set(seen).add(value.text)));
      }
      if (ts.isObjectLiteralExpression(value)) {
        if (promptCallObject(value)) return true;
        return value.properties.some(part => ts.isSpreadAssignment(part) && named(part.expression, seen));
      }
      if (!ts.isCallExpression(value) || !ts.isIdentifier(value.expression)) return false;
      const name = value.expression.text, ref = imported.get(name);
      return builders.has(name) || (!!ref && !shadowed.has(name) && exportsPromptHelper(ref.path, ref.name));
    };
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const callee = unwrapExpression(node.expression);
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        if (ts.isIdentifier(callee)) {
          const name = callee.text;
          if (!shadowed.has(name) && registryResolvers.has(name)) {
            unit.callsRegistryResolver = true;
          }
          const kind = direct.get(name);
          if (kind) unit.modelCalls.push({ kind, line });
          if ((name === "complete" || name === "completeText" || name === "completeJson") && filePath.startsWith("plugins/")) {
            unit.modelCalls.push({ kind: name, line, named: named(node.arguments[0]) });
          }
          if (knownUnitIds.has(name) && name !== unit.id) {
            unit.calledLocalUnits.add(name);
          }
        } else if (ts.isPropertyAccessExpression(callee)) {
          const method = callee.name.text;
          const receiver = unwrapExpression(callee.expression);
          const receiverName = ts.isIdentifier(receiver) ? receiver.text : ts.isPropertyAccessExpression(receiver) ? receiver.name.text : "";
          const isModelComplete = method === "complete"
            && node.arguments.length > 0
            && receiver.kind !== ts.SyntaxKind.ThisKeyword
            && !NON_MODEL_COMPLETE_RECEIVERS.has(receiverName)
            && !isThinTypedModelForwarder(node, imported);
          if ((method === "complete" ? isModelComplete : METHOD_MODEL_CALLS.has(method)) && (method !== "completeText" || node.arguments.length > 0)) {
            const typed = method === "completeText" || method === "complete" || method === "completeJson";
            // The public client validates PromptCall before forwarding (uuid, call, options) to its Host port.
            const payload = filePath === "packages/plugin-runtime/src/model-service.ts" && receiverName === "port" ? 1 : 0;
            unit.modelCalls.push({ kind: `.${method}`, line, ...(typed ? { named: named(node.arguments[payload]) } : {}) });
          }
          if (entry.className) {
            if (receiver.kind === ts.SyntaxKind.ThisKeyword || (ts.isIdentifier(receiver) && receiver.text === entry.className)) {
              const targetId = `${entry.className}.${method}`;
              if (knownUnitIds.has(targetId) && targetId !== unit.id) {
                unit.calledLocalUnits.add(targetId);
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(entry.node);
  }

  const reaches = (unitId: string, predicate: (unit: CallableUnit) => boolean, seen = new Set<string>()): boolean => {
    if (seen.has(unitId)) return false;
    seen.add(unitId);
    const unit = units.get(unitId);
    if (!unit) return false;
    if (predicate(unit)) return true;
    for (const childId of unit.calledLocalUnits) {
      if (reaches(childId, predicate, seen)) return true;
    }
    return false;
  };

  const callersOf = new Map<string, Set<string>>();
  for (const unit of units.values()) {
    for (const target of unit.calledLocalUnits) {
      let callers = callersOf.get(target);
      if (!callers) {
        callers = new Set<string>();
        callersOf.set(target, callers);
      }
      callers.add(unit.id);
    }
  }

  const unitBoundFor = (unitId: string, seen = new Set<string>()): boolean => {
    if (seen.has(unitId)) return false;
    seen.add(unitId);
    const unit = units.get(unitId);
    if (!unit) return false;
    if (reaches(unitId, item => item.callsRegistryResolver)) return true;
    if (unit.exported) return false;
    const callers = callersOf.get(unitId);
    if (!callers || callers.size === 0) return false;
    for (const callerId of callers) {
      if (!unitBoundFor(callerId, new Set(seen))) return false;
    }
    return true;
  };

  const calls: string[] = [];
  const unregistered: string[] = [];
  for (const unit of units.values()) {
    for (const call of unit.modelCalls) {
      const label = `${filePath}:${call.line} (${unit.id} -> ${call.kind})`;
      calls.push(label);
      if (!(call.named ?? unitBoundFor(unit.id))) {
        unregistered.push(label);
      }
    }
  }
  return { calls, unregistered };
}

test("Host, Plugin, Module and Horizontal call sites reach a model only through verified prompt-registry resolvers, apart from the low-level allowlist", () => {
  const offenders: string[] = [];
  const pending = new Map(Object.entries(LOW_LEVEL_MODEL_CALL_ALLOWLIST).map(([path, entry]) => {
    assert.ok(entry.reason.trim(), path);
    return [path, [...entry.sites]] as const;
  }));
  for (const path of RUNTIME_SOURCES) {
    const inspected = inspectModelCallSites(path, read(path));
    for (const label of inspected.calls) {
      const sites = pending.get(path), name = label.slice(label.lastIndexOf("(") + 1, -1);
      const index = sites?.indexOf(name) ?? -1;
      if (sites && index >= 0) sites.splice(index, 1);
      else if (inspected.unregistered.includes(label)) offenders.push(label);
    }
  }
  assert.deepEqual(offenders, [], "a model call must resolve the actual payload it sends");
  assert.deepEqual([...pending].filter(([, sites]) => sites.length), [], "delete obsolete transport entries");
});

test("per-call-site AST gate rejects sibling rogue calls, comment-only mentions, and unimported fake resolvers", () => {
  const siblingRogue = `
    import { platformPrompt } from "./agent-definitions/instructions.js";
    import { hostTextGeneration, hostTextForCommit } from "./host-complete-text.js";
    export function legitimate(home: string, prompt: any) {
      const generate = hostTextGeneration({ homeDirectory: home });
      return generate?.(platformPrompt(home, prompt, "ok").system);
    }
    export function sneaky(home: string) {
      // platformPrompt mentioned in comment must never bypass the gate
      return hostTextForCommit(home);
    }
  `;
  const siblingResult = inspectModelCallSites("apps/local-host/src/synthetic-rogue.ts", siblingRogue);
  assert.equal(siblingResult.unregistered.length, 1, JSON.stringify(siblingResult));
  assert.match(siblingResult.unregistered[0]!, /sneaky -> hostTextForCommit/);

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
    import { platformPrompt } from "./agent-definitions/instructions.js";
    import { hostTextGeneration, hostTextForCommit } from "./host-complete-text.js";
    export class MixedService {
      legitimate(home: string, prompt: any) {
        const generate = hostTextGeneration({ homeDirectory: home });
        return generate?.(platformPrompt(home, prompt, "ok").system);
      }
      rogue(home: string) {
        return hostTextForCommit(home);
      }
      private internalHelper(home: string) {
        return hostTextGeneration({ homeDirectory: home });
      }
      validCaller(home: string, prompt: any) {
        const generate = this.internalHelper(home);
        return generate?.(platformPrompt(home, prompt, "ok").system);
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

test("a runtime file that asks the judgment service through the TypeSafe provider factory says where its questions come from", () => {
  const callers = RUNTIME_SOURCES.filter(path => /createPrologueTypeSafeProvider\(/.test(read(path)) && !TYPESAFE_FACTORIES.has(path)).sort();
  assert.deepEqual(callers, Object.keys(TYPESAFE_CALLERS).sort(), "a file that builds a TypeSafe provider is listed in TYPESAFE_CALLERS with its reason, and a file that no longer does is taken off it");
  for (const [path, reason] of Object.entries(TYPESAFE_CALLERS)) assert.ok(reason.replace(/\s+/g, "").length >= 12, `${path}: say where its questions come from`);
});
