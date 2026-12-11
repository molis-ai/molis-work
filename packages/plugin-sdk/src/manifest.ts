import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { directoryWordProblems } from "./ui/directory-words.js";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isReservedCapability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { knownPluginSyncFields, parsePluginSyncDeclaration } from "./plugin-sync.js";
import { SURFACE_BROWSER_PERMISSION, type PluginDeclarationProblem, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { UI_VIEW_SLOTS } from "@molis-ai/molis-work-contracts/platform/ui";
import { isMemoryPluginScene } from "@molis-ai/molis-work-contracts/services/memory";
import { inspectActionCrossReferences } from "./action-cross-references.js";
import { inspectActionDeclarations } from "./action-declarations.js";
import { readManifestRefreshFields } from "./manifest-refresh.js";
import { inspectAgentDeclaration } from "./agent-declarations.js";
import { inspectContentPlugin } from "./content-plugin.js";
import { quoted, refuseDeclarations } from "./declaration-problems.js";
import { inspectSkillDeclarations } from "./skill-declarations.js";
import { validateSettingsDeclaration } from "./settings-declaration.js";
import { validateAdoptsDeclaration } from "./adopts-declaration.js";
import { isRecord } from "./json-value.js";
import { artifactDeclarationProblems } from "./artifact-declarations.js";
import { backgroundDeclarationProblems } from "./background-declarations.js";
import { attentionDeclarationProblems, attentionSyncDeclarationProblems } from "./attention-declarations.js";
import { readGroupDeclarationProblems } from "./read-group-declarations.js";
import { validatePresentationDeclaration } from "./presentation-declaration.js";
import { connectionDeclarationProblems } from "./connection-declarations.js";
import { databaseDeclarationProblems } from "./database-declarations.js";
import { integrationDeclarationProblems } from "./integration-declarations.js";
import { ownerFilesDeclarationProblems } from "./owner-files-declaration.js";
import { imageGenerationDeclarationProblems, limitsDeclarationProblems, localAccessDeclarationProblems, localToolsDeclarationProblems, reviewsDeclarationProblems, runtimeDeclarationProblems, vcsDeclarationProblems } from "./service-declarations.js";
import { inspectContextDeclarations } from "./context-declarations.js";
import { localeDeclarationProblems } from "./locale-declarations.js";
import { inspectEventDeclarations, inspectPortDeclarations } from "./wiring-declarations.js";
import { pageRouteProblems } from "./page-routes.js";
import { subjectContextProblems } from "./subject-context.js";
import { settingsReadActions, stageDataPlacementProblems, uiIconDeclarationProblems, viewPlacementProblems } from "./view-placement-declarations.js";
import { fileHandlerDeclarationProblems } from "./file-handler-declarations.js";
import { observationDeclarationProblems } from "./observation-declarations.js";
import { isPluginUuid } from "./plugin-uuid.js";
import { isPluginOrPlatformId } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { partitionDeclarationProblems } from "./partition-declarations.js";
import { inspectStateMachineDeclarations } from "./state-machine-declaration.js";
import { uiHelpDeclarationProblems } from "./ui/on-demand-help.js";



const ROUTE_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const PERMISSION_ENTRY_KEYS: ReadonlySet<string> = new Set(["permission", "reason", "reason_text", "origins"]);
// Adding or removing a contract field must also update the wire validator.
const MANIFEST_FIELDS = {
  action_scenes: true, actions: true, adopts: true, agent: true, artifacts: true, attention: true, background: true,
  badges: true, blueprint: true, capabilities: true, connection_services: true, connections: true, databases: true,
  dependencies: true, entrypoints: true, events: true, file_handlers: true, home: true, image_generation: true,
  integrations: true, kind: true, limits: true, local_access: true, local_tools: true, mainline: true, market: true,
  memory_scene: true, methods: true, name: true, name_text: true, observation: true, overview_projection: true,
  owner_files: true, permissions: true, person_settings: true, plugin_uuid: true, ports: true, presentation: true,
  process_items: true, publisher: true, push: true, realtime: true, read_groups: true, requires: true, reviews: true, routes: true,
  runtime: true, settings_entries: true, source_presentations: true, state_machines: true, summary: true,
  summary_text: true, supersedes: true, sync: true, ui: true, vcs: true,
} satisfies Record<keyof PluginManifest, true>;

/**
 * Validate the public wire shape before authors or tools use any Manifest fields. Reading a Manifest records nothing: each of its declarations
 * checks its words against the Manifest's own prefix (`pluginTextOwner`), so a package that has not passed its identity checks yet cannot change
 * whose words are whose by being read (S-84).
 */
export function parsePluginManifest(input: unknown): PluginManifest {
  const manifest = record(input, "Manifest");
  for (const field of Object.keys(manifest)) {
    if (!Object.hasOwn(MANIFEST_FIELDS, field)) {
      const label = quoted(field);
      throw pluginErrors.manifest_invalid(`Unknown top-level Manifest field: ${label}`, { reason: "unknown_field", field },
        { key: "common.plugin-manifest.unknown-top-level-field", args: { field: label } });
    }
  }
  const publisher = manifest.publisher === undefined ? undefined : record(manifest.publisher, "publisher");
  // A plugin's UUID, or a platform part's `system.<name>` (lower-case letters, digits and hyphens): the id stands in routes and file names.
  if (!text(manifest.plugin_uuid) || !isPluginOrPlatformId(manifest.plugin_uuid)
    || !text(manifest.name) || (publisher !== undefined && !text(publisher.publisher_id))
    || (manifest.kind !== "native" && manifest.kind !== "integration" && manifest.kind !== "app" && manifest.kind !== "content")) {
    throw pluginErrors.manifest_invalid("Plugin Manifest 身份、名称或类型不合法");
  }
  // A text reference names its owner by this id and refuses a longer one, so a longer id would fail every page that draws the plugin's words.
  // A plugin with only declarations is held to its own list of keys first, so a key it may not write is refused by name.
  if (manifest.kind === "content") { const problems = inspectContentPlugin(manifest); if (problems.length) refuseDeclarations(problems); }
  inspectOptionalDeclarations(manifest);
  inspectStateMachineDeclarations(manifest.state_machines, manifest.plugin_uuid);
  inspectPresentation(manifest);
  if (manifest.memory_scene !== undefined && !isMemoryPluginScene(manifest.memory_scene)) {
    invalid('memory_scene 只能是 "common"，或这个插件自己的场景名：小写字母开头、只用小写字母、数字和连字符、至多 40 字，且不是 assistant、agent、both');
  }
  if (manifest.supersedes !== undefined) {
    if (!text(manifest.supersedes) || !isPluginUuid(manifest.supersedes) || manifest.supersedes === manifest.plugin_uuid) {
      invalid("supersedes 必须是另一个插件的 UUID");
    }
  }
  if (!Array.isArray(manifest.entrypoints) || (manifest.entrypoints.length === 0 && manifest.kind !== "content")) {
    throw pluginErrors.entrypoint_missing("Plugin 至少需要一个 entrypoint");
  }
  const deployments = new Set<string>();
  for (const value of manifest.entrypoints) {
    const entry = record(value, "entrypoint");
    if ((entry.deployment !== "local" && entry.deployment !== "server")
      || !text(entry.entrypoint) || deployments.has(entry.deployment)) {
      throw pluginErrors.entrypoint_missing("同一部署环境只能声明一个有效 entrypoint");
    }
    deployments.add(entry.deployment);
  }
  if (!Array.isArray(manifest.permissions)) {
    throw pluginErrors.permission_invalid("Plugin permissions 必须为数组");
  }
  const permissions = new Set<string>();
  for (const value of manifest.permissions) {
    const permission = record(value, "permission");
    if (!text(permission.permission) || !text(permission.reason) || permissions.has(permission.permission)) {
      throw pluginErrors.permission_invalid("Plugin permission 必须唯一并说明用途");
    }
    // Install means grant (user decision 2026-11-28): every declared permission is in effect once installed, so none is optional.
    if (Object.hasOwn(permission, "required")) throw pluginErrors.permission_invalid("Plugin permission 不再区分必需与可选：安装即授权，去掉 required");
    const unknownPermissionKeys = Object.keys(permission).filter(key => !PERMISSION_ENTRY_KEYS.has(key));
    if (unknownPermissionKeys.length > 0) {
      throw pluginErrors.permission_invalid(`Plugin permission 包含未声明字段：${unknownPermissionKeys.join("、")}`);
    }
    // A capability only the platform writes (a person's stored allow, a directory, a space, a platform service) is never a Manifest line: the
    // install sheet's agreement and the person's settings give it, so a Manifest cannot grant it to itself.
    // Read as written but compared as the platform keys it, so a leading space or another letter case is no way past (security review 12-05).
    if (isReservedCapability(permission.permission.trim().toLowerCase())) throw pluginErrors.permission_invalid(`${permission.permission} 由平台按本人的同意记录，插件清单不能声明`);
    permissions.add(permission.permission);
    if (permission.permission === SURFACE_BROWSER_PERMISSION) {
      // Coarse and exact, like a site rule: a path or query would make the declaration say less than it allows.
      if (!Array.isArray(permission.origins) || permission.origins.length === 0 || permission.origins.some(origin => !isWebOrigin(origin))) {
        throw pluginErrors.permission_invalid("surface:browser 的 origins 必须列出完整的网站来源（如 https://example.com），不带路径、查询串或片段");
      }
    } else if (permission.origins !== undefined) {
      throw pluginErrors.permission_invalid("只有 surface:browser 可以列出 origins");
    }
  }
  const databaseProblems = databaseDeclarationProblems(manifest.databases, permissions);
  if (databaseProblems.length > 0) invalid(databaseProblems.join("；"));
  const serviceProblems = [...ownerFilesDeclarationProblems(manifest.owner_files, permissions),
    ...imageGenerationDeclarationProblems(manifest.image_generation, permissions), ...localToolsDeclarationProblems(manifest.local_tools, permissions),
    ...vcsDeclarationProblems(manifest.vcs, permissions), ...reviewsDeclarationProblems(manifest.reviews, permissions),
    ...runtimeDeclarationProblems(manifest.runtime), ...localAccessDeclarationProblems(manifest.local_access), ...limitsDeclarationProblems(manifest.limits)];
  if (serviceProblems.length > 0) invalid(serviceProblems.join("；"));
  const capabilities = record(manifest.capabilities, "capabilities");
  if (Object.hasOwn(capabilities, "consumes")) {
    invalid("capabilities.consumes 已取消：同域已启用能力默认放行，请删除 consumes");
  }
  strings(capabilities.provides, "capabilities.provides");
  for (const field of ["artifacts", "process_items"] as const) {
    if (field === "process_items" && manifest.process_items === undefined) continue;
    const declared = record(manifest[field], field);
    for (const key of ["produces", "consumes"] as const) {
      const types = declared[key];
      if (!Array.isArray(types)) invalid(`${field}.${key} 必须为数组`);
      for (const value of types) {
        const type = record(value, `${field}.${key}`);
        if (!text(type.artifact_type_id) || typeof type.schema_version !== "number"
          || !Number.isSafeInteger(type.schema_version) || type.schema_version < 1) {
          invalid("类型必须声明 type ID 与正整数 schema_version");
        }
        if ((field !== "artifacts" || key !== "produces") && Object.hasOwn(type, "title_text")) {
          invalid("title_text 只用于 artifacts.produces");
        }
        // Only a producer may let a person copy its type out of the project (Shelf), and only by writing `true`.
        if (key === "consumes" && Object.hasOwn(type, "copy_out")) invalid(`${field}.consumes 不能写 copy_out，只有产出方能标`);
        if (key === "produces" && type.copy_out !== undefined && type.copy_out !== true) invalid(`${field}.produces 的 copy_out 只能写 true`);
      }
    }
  }
  const ui = record(manifest.ui, "ui");
  strings(ui.contributions, "ui.contributions");
  if (Object.hasOwn(ui, "messages")) {
    throw pluginErrors.declaration_invalid("ui.messages 已取消：界面文字请放在 locales/<语言>.json 并声明 ui.locales，请删掉这一项");
  }
  if (Object.hasOwn(ui, "translations")) {
    throw pluginErrors.declaration_invalid("ui.translations 已取消：界面文字请放在 locales/<语言>.json 并声明 ui.locales，请删掉这一项");
  }
  if (ui.commands !== undefined) throw pluginErrors.declaration_invalid("ui.commands 已取消：没有界面调用插件的命令，请删掉这一项（BL-363）");

  const parsed = input as PluginManifest;
  assertDeclarations(parsed, ui);
  const directory = directoryWordProblems(parsed);
  if (directory.length) throw pluginErrors.declaration_invalid(directory.join("；"));
  const read = readManifestRefreshFields(manifest) as PluginManifest;
  // Unknown sync keys were ignored by validation and are not carried into the effective manifest either.
  const effective = read.sync ? { ...read, sync: knownPluginSyncFields(read.sync) } : read;
  if (!effective.publisher || Object.keys(effective.publisher).length === 1) return effective;
  return { ...effective, publisher: { publisher_id: effective.publisher.publisher_id } };
}

function inspectOptionalDeclarations(manifest: Record<string, unknown>): void {
  if (manifest.sync === undefined) return;
  try { parsePluginSyncDeclaration(manifest.sync); }
  catch (error) {
    if (error instanceof ActionError) throw pluginErrors.manifest_invalid(error.message, error.details);
    throw error;
  }
}


/** What the market and the page heading show (W5-02 B2): `summary` is non-empty once trimmed. */
function inspectPresentation(manifest: Record<string, unknown>): void {
  const summary = typeof manifest.summary === "string" ? manifest.summary.trim() : null;
  if (manifest.summary !== undefined && !summary) invalid(`summary 必须是非空文字`);
  if (Object.hasOwn(manifest, "name_en")) invalid("Manifest 不接收 name_en：请声明 name_text 并在语言文件中写词");
}

function blueprintDeclarationProblems(manifest: PluginManifest, ui: Record<string, unknown>): PluginDeclarationProblem[] {
  const blueprint: unknown = manifest.blueprint;
  if (blueprint === undefined) return [];
  if (manifest.kind !== "content") return [{ path: "blueprint", reason: "只有 kind: content 的包可以声明场景包" }];
  if (!isRecord(blueprint) || Object.keys(blueprint).some(key => key !== "locales") || !Array.isArray(blueprint.locales)) {
    return [{ path: "blueprint", reason: "场景包必须只声明 locales 译文列表，单语言写空列表" }];
  }
  const locales = ui.locales;
  if (!isRecord(locales) || !Array.isArray(locales.available)) return [{ path: "blueprint", reason: "场景包必须声明 ui.locales" }];
  const seen = new Set<string>(), problems: PluginDeclarationProblem[] = [];
  for (const [index, locale] of (blueprint.locales as unknown[]).entries()) {
    if (typeof locale !== "string" || !locales.available.includes(locale) || locale === locales.default || seen.has(locale)) {
      problems.push({ path: `blueprint.locales[${index}]`, reason: "译文语言必须在 ui.locales.available 中，不能重复或使用默认语言" });
    } else seen.add(locale);
  }
  return problems;
}

function assertDeclarations(parsed: PluginManifest, ui: Record<string, unknown>): void {
  const problems: Array<string | PluginDeclarationProblem> = [];
  // The checks below that bind a text reference read the plugin's own prefix, in scope while the Manifest is read (`parsePluginManifest`).
  problems.push(...inspectActionDeclarations(parsed.actions, parsed.action_scenes), ...inspectActionCrossReferences(parsed.actions));
  const declaredPermissions = new Set(parsed.permissions.map(p => p.permission));
  for (const action of Array.isArray(parsed.actions) ? parsed.actions : []) {
    for (const permission of Array.isArray(action?.action?.permissions) ? action.action.permissions : []) {
      if (!declaredPermissions.has(permission)) problems.push(`能力 ${action.capability_id} 使用未声明权限 ${permission}`);
    }
  }
  for (const scene of Array.isArray(parsed.action_scenes) ? parsed.action_scenes : []) {
    for (const permission of [...(Array.isArray(scene?.permissions) ? scene.permissions : []), ...(Array.isArray(scene?.configuration_permissions) ? scene.configuration_permissions : [])]) {
      if (!declaredPermissions.has(permission)) problems.push(`场景 ${scene.scene_id} 使用未声明权限 ${permission}`);
    }
  }
  problems.push(...inspectPortDeclarations(parsed.ports, parsed.plugin_uuid));
  problems.push(...inspectEventDeclarations(parsed.plugin_uuid, parsed.events, declaredPermissions));
  problems.push(...inspectAgentDeclaration(
    parsed.agent,
    (parsed.ports?.inputs ?? []).map((input) => input.port),
    parsed.methods,
  ));
  problems.push(...inspectSkillDeclarations(parsed.methods));
  // A translated body is one of the package's languages, never its default: the file list is derived from this, no more and no less.
  for (const method of Array.isArray(parsed.methods) ? parsed.methods : []) {
    if (!Array.isArray(method?.locales)) continue;
    const declared = parsed.ui?.locales;
    if (!declared) problems.push(`方法 ${method.skill_id} 写了 locales，但插件没有声明 ui.locales`);
    else for (const locale of method.locales) {
      if (locale === declared.default) problems.push(`方法 ${method.skill_id} 的 locales 只列译文，不写默认语言 ${locale}`);
      else if (!declared.available.includes(locale)) problems.push(`方法 ${method.skill_id} 的 locales 里的 ${locale} 不在 ui.locales.available 里`);
    }
  }
  problems.push(...uiIconDeclarationProblems(ui.icon, "ui.icon"));
  problems.push(...inspectViewDeclarations(parsed, ui));
  problems.push(...fileHandlerDeclarationProblems(parsed));
  problems.push(...observationDeclarationProblems(parsed));
  problems.push(...pageRouteProblems(parsed));
  problems.push(...subjectContextProblems(parsed));
  problems.push(...localeDeclarationProblems(parsed));
  problems.push(...uiHelpDeclarationProblems(parsed));
  problems.push(...validateSettingsDeclaration(parsed), ...blueprintDeclarationProblems(parsed, ui), ...validateAdoptsDeclaration(parsed));
  problems.push(...inspectRouteDeclarations(parsed));
  problems.push(...inspectRequirementDeclarations(parsed));
  problems.push(...inspectPortPermissions(parsed));
  problems.push(...artifactDeclarationProblems(parsed));
  problems.push(...inspectContextDeclarations(parsed));
  problems.push(...backgroundDeclarationProblems(parsed.background, declaredPermissions));
  problems.push(...connectionDeclarationProblems(parsed.connections, declaredPermissions));
  problems.push(...integrationDeclarationProblems(parsed));
  problems.push(...attentionDeclarationProblems(parsed.attention, declaredPermissions), ...attentionSyncDeclarationProblems(parsed));
  problems.push(...readGroupDeclarationProblems(parsed.read_groups, parsed.actions));
  problems.push(...validatePresentationDeclaration(parsed));
  problems.push(...partitionDeclarationProblems(parsed));
  if (problems.length) refuseDeclarations(problems);
}

function inspectViewDeclarations(parsed: PluginManifest, ui: Record<string, unknown>): string[] {
  const views = parsed.ui.views;
  if (views === undefined) return [];
  if (!Array.isArray(ui.views)) return ["ui.views 必须为数组"];
  const problems: string[] = [];
  const contributions = new Set(parsed.ui.contributions);
  const readables = settingsReadActions(parsed);
  const declaredActions = new Set((Array.isArray(parsed.actions) ? parsed.actions : []).filter(isRecord).map(action => action.capability_id).filter(text));
  const seen = new Set<string>();
  for (const view of views) {
    if (!text(view.view_id)) {
      problems.push("视图缺少 ID");
      continue;
    }
    if (seen.has(view.view_id)) {
      problems.push(`视图重复：${view.view_id}`);
      continue;
    }
    seen.add(view.view_id);
    if (!UI_VIEW_SLOTS.includes(view.slot)) {
      problems.push(`视图 ${view.view_id} 的 slot 不合法`);
    }
    if (view.context_binding !== undefined && (view.slot !== "side" || view.context_binding !== "focused-object")) {
      problems.push(`视图 ${view.view_id} 的 context_binding 只支持 side 的 focused-object`);
    }
    if (!text(view.title)) problems.push(`视图 ${view.view_id} 缺少标题`);
    const contributionId = view.contribution_id ?? `${parsed.plugin_uuid}.${view.view_id}`;
    if (!contributions.has(contributionId)) {
      problems.push(`视图 ${view.view_id} 的 contribution ${contributionId} 未在 ui.contributions 声明`);
    }
    problems.push(...viewPlacementProblems(view, readables, declaredActions));
  }
  problems.push(...stageDataPlacementProblems(views));
  for (const view of views) {
    if (view.opens_items !== undefined && typeof view.opens_items !== "boolean") problems.push(`视图 ${view.view_id} 的 opens_items 必须是布尔值`);
    else if (view.opens_items === true && view.slot !== "side") problems.push(`视图 ${view.view_id} 的 opens_items 只能用在 side 视图上`);
  }
  if (views.filter((view) => view.opens_items === true).length > 1) problems.push("一个插件至多一个视图写 opens_items");
  return problems;
}

/** A declared folder upload may contain 64 MiB of files encoded as JSON/base64. */
const MAX_ROUTE_BODY_BYTES = 96 * 1024 * 1024;

function inspectRouteDeclarations(parsed: PluginManifest): string[] {
  const routes = parsed.routes;
  if (routes === undefined) return [];
  const problems: string[] = [];
  const permissions = new Set(parsed.permissions.map((item) => item.permission));
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  for (const route of routes) {
    if (!text(route.route_id)) {
      problems.push("路由缺少 ID");
      continue;
    }
    if (seenIds.has(route.route_id)) {
      problems.push(`路由重复：${route.route_id}`);
      continue;
    }
    seenIds.add(route.route_id);
    if (!ROUTE_METHODS.includes(route.method)) {
      problems.push(`路由 ${route.route_id} 的方法不合法`);
    }
    if (!text(route.path) || !route.path.startsWith("/") || route.path.includes("..")) {
      problems.push(`路由 ${route.route_id} 的路径不合法`);
      continue;
    }
    const key = `${route.method} ${route.path}`;
    if (seenPaths.has(key)) problems.push(`路由路径重复：${key}`);
    seenPaths.add(key);
    if (route.permission !== undefined && !permissions.has(route.permission)) {
      problems.push(`路由 ${route.route_id} 要求未声明的权限 ${route.permission}`);
    }
    if (route.max_body_bytes !== undefined && !(Number.isSafeInteger(route.max_body_bytes) && route.max_body_bytes > 0 && route.max_body_bytes <= MAX_ROUTE_BODY_BYTES)) {
      problems.push(`路由 ${route.route_id} 的请求体上限不合法（1 到 ${MAX_ROUTE_BODY_BYTES} 字节）`);
    }
    if (route.stream !== undefined && !(route.stream === "ndjson" && route.method === "POST")) {
      problems.push(`路由 ${route.route_id} 的流式回复不合法（只有 POST 能声明 "ndjson"）`);
    }
  }
  return problems;
}

function inspectRequirementDeclarations(parsed: PluginManifest): string[] {
  const requires = parsed.requires;
  if (requires === undefined) return [];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const requirement of requires) {
    if (!text(requirement.capability_id)) {
      problems.push("依赖缺少 Capability ID");
      continue;
    }
    const key = `${requirement.capability_id}`;
    if (seen.has(key)) {
      problems.push(`依赖重复：${key}`);
      continue;
    }
    seen.add(key);
    if (!text(requirement.reason)) {
      problems.push(`依赖 ${key} 必须说明用途`);
    }
  }
  return problems;
}

/**
 * Ports move Artifacts, so a Manifest that declares them must also declare the
 * Artifact permission it will need. Catching it here means an author learns at
 * validation time instead of at the first publish.
 */
function inspectPortPermissions(parsed: PluginManifest): string[] {
  const ports = parsed.ports;
  if (!ports) return [];
  const permissions = new Set(parsed.permissions.map((item) => item.permission));
  const problems: string[] = [];
  if (ports.outputs.length > 0 && !permissions.has("artifact:write")) {
    problems.push("声明了输出端口就必须声明 artifact:write 权限");
  }
  if (ports.inputs.length > 0 && !permissions.has("artifact:read")) {
    problems.push("声明了输入端口就必须声明 artifact:read 权限");
  }

  // Ports and the type declarations must agree. `artifacts` and `process_items` remain the security-relevant lists the
  // Host checks at publish time; a port naming a type missing from both would only fail on the first publish.
  const typeKey = (artifactTypeId: string, schemaVersion: number) =>
    `${artifactTypeId}@${schemaVersion}`;
  // A port carries either kind: process items it records, or 成果 it pins and then selects.
  const keys = (items: ReadonlyArray<{ artifact_type_id: string; schema_version: number }> | undefined) =>
    new Set((items ?? []).map((item) => typeKey(item.artifact_type_id, item.schema_version)));
  const pinned = keys(parsed.artifacts.produces), recorded = keys(parsed.process_items?.produces);
  const produces = new Set([...pinned, ...recorded]);
  const consumes = new Set([...keys(parsed.artifacts.consumes), ...keys(parsed.process_items?.consumes)]);
  for (const key of pinned) {
    if (recorded.has(key)) problems.push(`类型 ${key} 不能既是成果又是过程项`);
  }
  for (const output of ports.outputs) {
    const key = typeKey(output.artifact_type_id, output.schema_version);
    if (!produces.has(key)) {
      problems.push(`输出端口 ${output.port} 的类型 ${key} 没有列入 artifacts.produces 或 process_items.produces`);
    }
  }
  for (const port of ports.inputs) {
    const key = typeKey(port.artifact_type_id, port.schema_version);
    if (!consumes.has(key)) {
      problems.push(`输入端口 ${port.port} 的类型 ${key} 没有列入 artifacts.consumes 或 process_items.consumes`);
    }
  }
  return problems;
}

function isWebOrigin(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try { const url = new URL(value); return (url.protocol === "https:" || url.protocol === "http:") && url.origin === value; } catch { return false; }
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(`${label} 必须为对象`);
  return value as Record<string, unknown>;
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function strings(value: unknown, label: string): void {
  if (!Array.isArray(value) || !value.every(text)) invalid(`${label} 必须为非空字符串数组（可为空数组）`);
}

function invalid(message: string): never {
  throw pluginErrors.manifest_invalid(message);
}
