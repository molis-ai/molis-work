import { directoryWordProblems } from "./ui/directory-words.js";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isReservedCapability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { parsePluginSyncDeclaration } from "./plugin-sync.js";
import { SURFACE_BROWSER_PERMISSION, type PluginDeclarationProblem, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { TEXT_REF_LIMITS, UI_VIEW_SLOTS } from "@molis-ai/molis-work-contracts/platform/ui";
import { isMemoryPluginScene } from "@molis-ai/molis-work-contracts/services/memory";
import { inspectActionCrossReferences } from "./action-cross-references.js";
import { inspectActionDeclarations } from "./action-declarations.js";
import { readManifestRefreshFields } from "./manifest-refresh.js";
import { inspectAgentDeclaration } from "./agent-declarations.js";
import { inspectContentPlugin } from "./content-plugin.js";
import { refuseDeclarations } from "./declaration-problems.js";
import { inspectSkillDeclarations } from "./skill-declarations.js";
import { validateSettingsDeclaration } from "./settings-declaration.js";
import { validateAdoptsDeclaration } from "./adopts-declaration.js";
import { isRecord } from "./json-value.js";
import { artifactDeclarationProblems } from "./artifact-declarations.js";
import { backgroundDeclarationProblems } from "./background-declarations.js";
import { demoSeedDeclarationProblems } from "./demo-seed-declarations.js";
import { attentionDeclarationProblems, attentionSyncDeclarationProblems } from "./attention-declarations.js";
import { readGroupDeclarationProblems } from "./read-group-declarations.js";
import { taskSubjectDeclarationProblems } from "./task-subject-declarations.js";
import { validatePresentationDeclaration } from "./presentation-declaration.js";
import { connectionDeclarationProblems } from "./connection-declarations.js";
import { databaseDeclarationProblems } from "./database-declarations.js";
import { integrationDeclarationProblems } from "./integration-declarations.js";
import { ownerFilesDeclarationProblems } from "./owner-files-declaration.js";
import { imageGenerationDeclarationProblems, localAccessDeclarationProblems, localToolsDeclarationProblems, reviewsDeclarationProblems, runtimeDeclarationProblems, vcsDeclarationProblems } from "./service-declarations.js";
import { inspectContextDeclarations } from "./context-declarations.js";
import { localeDeclarationProblems } from "./locale-declarations.js";
import { inspectEventDeclarations, inspectPortDeclarations } from "./wiring-declarations.js";
import { pageRouteProblems } from "./page-routes.js";
import { subjectContextProblems } from "./subject-context.js";
import { workTerminalDeclarationProblems } from "./work-terminal.js";
import { settingsReadActions, stageDataPlacementProblems, viewPlacementProblems } from "./view-placement-declarations.js";
import { isPluginUuid } from "./plugin-uuid.js";
import { isPluginOrPlatformId } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { partitionDeclarationProblems } from "./partition-declarations.js";
import { inspectStateMachineDeclarations } from "./state-machine-declaration.js";
import { uiHelpDeclarationProblems } from "./ui/on-demand-help.js";



const ROUTE_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const NUMERIC = "(?:0|[1-9]\\d*)";
const PRERELEASE_IDENTIFIER = "(?:0|[1-9]\\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)";
const SEMVER = new RegExp(`^${NUMERIC}\\.${NUMERIC}\\.${NUMERIC}(?:-${PRERELEASE_IDENTIFIER}(?:\\.${PRERELEASE_IDENTIFIER})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`, "u");

/**
 * Validate the public wire shape before authors or tools use any Manifest fields. Reading a Manifest records nothing: each of its declarations
 * checks its words against the Manifest's own prefix (`pluginTextOwner`), so a package that has not passed its identity checks yet cannot change
 * whose words are whose by being read (S-84).
 */
export function parsePluginManifest(input: unknown): PluginManifest {
  const manifest = record(input, "Manifest");
  const publisher = record(manifest.publisher, "publisher");
  // A plugin's UUID, or a platform part's `system.<name>` (lower-case letters, digits and hyphens): the id stands in routes and file names.
  if (!text(manifest.plugin_uuid) || !isPluginOrPlatformId(manifest.plugin_uuid)
    || !text(manifest.version) || !SEMVER.test(manifest.version)
    || !text(manifest.name) || !text(publisher.publisher_id) || !text(publisher.signature)
    || (manifest.kind !== "native" && manifest.kind !== "integration" && manifest.kind !== "app" && manifest.kind !== "content")) {
    throw pluginErrors.manifest_invalid("Plugin Manifest 身份、名称、类型或版本不合法");
  }
  // A text reference names its owner by this id and refuses a longer one, so a longer id would fail every page that draws the plugin's words.
  if (manifest.plugin_uuid.length > TEXT_REF_LIMITS.owner) invalid(`plugin_uuid 最长 ${TEXT_REF_LIMITS.owner} 个字符`);
  // A plugin with only declarations is held to its own list of keys first, so a key it may not write is refused by name.
  if (manifest.kind === "content") { const problems = inspectContentPlugin(manifest); if (problems.length) refuseDeclarations(problems); }
  inspectOptionalDeclarations(manifest);
  inspectStateMachineDeclarations(manifest.state_machines, manifest.plugin_uuid);
  inspectUpgradeCompatibility(manifest);
  inspectPresentation(manifest);
  if (manifest.memory_scene !== undefined && !isMemoryPluginScene(manifest.memory_scene)) {
    invalid('memory_scene 只能是 "common"，或这个插件自己的场景名：小写字母开头、只用小写字母、数字和连字符、至多 40 字，且不是 assistant、agent、both');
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
    ...runtimeDeclarationProblems(manifest.runtime), ...localAccessDeclarationProblems(manifest.local_access)];
  if (serviceProblems.length > 0) invalid(serviceProblems.join("；"));
  const capabilities = record(manifest.capabilities, "capabilities");
  strings(capabilities.provides, "capabilities.provides");
  strings(capabilities.consumes, "capabilities.consumes");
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
  if (ui.embedded_plugins !== undefined) {
    strings(ui.embedded_plugins, "ui.embedded_plugins");
    const ids = ui.embedded_plugins as string[];
    if (ids.some(id => !isPluginUuid(id) || id === manifest.plugin_uuid) || new Set(ids).size !== ids.length) {
      invalid("ui.embedded_plugins 必须为不含自身、重复项的插件 UUID");
    }
  }

  const parsed = input as PluginManifest;
  assertDeclarations(parsed, ui);
  const directory = directoryWordProblems(parsed);
  if (directory.length) throw pluginErrors.declaration_invalid(directory.join("；"));
  return readManifestRefreshFields(manifest) as PluginManifest;
}

function inspectOptionalDeclarations(manifest: Record<string, unknown>): void {
  if (manifest.sync === undefined) return;
  try { parsePluginSyncDeclaration(manifest.sync); }
  catch (error) { invalid(error instanceof Error ? error.message : "同步声明不合法"); }
}

const SUMMARY_LIMIT = 120;

/** What the market and the page heading show (W5-02 B2): `summary` is non-empty and at most 120 characters once trimmed. */
function inspectPresentation(manifest: Record<string, unknown>): void {
  const summary = typeof manifest.summary === "string" ? manifest.summary.trim() : null;
  if (manifest.summary !== undefined && (!summary || [...summary].length > SUMMARY_LIMIT)) invalid(`summary 必须是不超过 ${SUMMARY_LIMIT} 字的非空文字`);
  if (Object.hasOwn(manifest, "name_en")) invalid("Manifest 不接收 name_en：请声明 name_text 并在语言文件中写词");
}

function inspectUpgradeCompatibility(manifest: Record<string, unknown>): void {
  const value = manifest.upgrade_compatibility;
  if (value === undefined) return;
  const compatibility = record(value, "upgrade_compatibility");
  const fields = ["compatible_from_versions", "migratable_from_versions"] as const;
  const seen = new Set<string>();
  let count = 0;
  for (const field of fields) {
    const versions = compatibility[field];
    if (versions === undefined) continue;
    if (!Array.isArray(versions)) invalid(`upgrade_compatibility.${field} 必须为数组`);
    count += versions.length;
    for (const version of versions) {
      if (typeof version !== "string" || !SEMVER.test(version) || seen.has(version)) {
        invalid("升级来源必须是不重复的精确 SemVer；每个来源只能声明为兼容或可迁移之一");
      }
      const isSameVersion = version === manifest.version;
      if (isSameVersion && field !== "compatible_from_versions") {
        invalid("同版本 Manifest 只能声明为直接兼容，不能声明为可迁移");
      }
      if (!isSameVersion && comparePluginVersions(version, String(manifest.version)) >= 0) {
        invalid("升级来源版本必须早于当前 Manifest 版本");
      }
      seen.add(version);
    }
  }
  if (count === 0) invalid("upgrade_compatibility 至少要声明一个兼容或可迁移来源版本");
}

export function comparePluginVersions(left: string, right: string): number {
  const parse = (value: string) => {
    const withoutBuild = value.split("+", 1)[0]!;
    const separator = withoutBuild.indexOf("-");
    const core = separator < 0 ? withoutBuild : withoutBuild.slice(0, separator);
    return { core: core.split(".").map(BigInt), prerelease: separator < 0 ? null : withoutBuild.slice(separator + 1).split(".") };
  };
  const a = parse(left), b = parse(right);
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index]! < b.core[index]! ? -1 : 1;
  }
  if (a.prerelease === null || b.prerelease === null) {
    return a.prerelease === b.prerelease ? 0 : a.prerelease === null ? 1 : -1;
  }
  for (let index = 0; index < Math.min(a.prerelease.length, b.prerelease.length); index += 1) {
    const leftPart = a.prerelease[index]!, rightPart = b.prerelease[index]!;
    if (leftPart === rightPart) continue;
    const leftNumeric = /^\d+$/u.test(leftPart), rightNumeric = /^\d+$/u.test(rightPart);
    if (leftNumeric && rightNumeric) return BigInt(leftPart) < BigInt(rightPart) ? -1 : 1;
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return leftPart < rightPart ? -1 : 1;
  }
  return a.prerelease.length === b.prerelease.length ? 0 : a.prerelease.length < b.prerelease.length ? -1 : 1;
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
  problems.push(...inspectViewDeclarations(parsed, ui));
  problems.push(...pageRouteProblems(parsed));
  problems.push(...subjectContextProblems(parsed));
  problems.push(...workTerminalDeclarationProblems(parsed));
  problems.push(...localeDeclarationProblems(parsed));
  problems.push(...uiHelpDeclarationProblems(parsed));
  problems.push(...validateSettingsDeclaration(parsed), ...blueprintDeclarationProblems(parsed, ui), ...validateAdoptsDeclaration(parsed));
  problems.push(...inspectRouteDeclarations(parsed));
  problems.push(...inspectRequirementDeclarations(parsed));
  problems.push(...inspectPortPermissions(parsed));
  problems.push(...artifactDeclarationProblems(parsed));
  problems.push(...inspectContextDeclarations(parsed));
  problems.push(...backgroundDeclarationProblems(parsed.background, declaredPermissions, parsed.actions));
  problems.push(...retiredDeclarationProblems(parsed));
  problems.push(...demoSeedDeclarationProblems(parsed.demo_seed, parsed.actions));
  problems.push(...connectionDeclarationProblems(parsed.connections, declaredPermissions, undefined,
    Array.isArray(parsed.integrations) && parsed.integrations.some(item => isRecord(item) && item.kind === "source")));
  problems.push(...integrationDeclarationProblems(parsed));
  problems.push(...attentionDeclarationProblems(parsed.attention, declaredPermissions), ...attentionSyncDeclarationProblems(parsed));
  problems.push(...readGroupDeclarationProblems(parsed.read_groups, parsed.actions));
  problems.push(...taskSubjectDeclarationProblems(parsed.task_subjects, parsed.actions));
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
    problems.push(...viewPlacementProblems(view, readables));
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
  const consumes = new Set(parsed.capabilities.consumes);
  const seen = new Set<string>();
  for (const requirement of requires) {
    if (!text(requirement.capability_id)) {
      problems.push("依赖缺少 Capability ID");
      continue;
    }
    if (!Number.isSafeInteger(requirement.version) || requirement.version < 1) {
      problems.push(`依赖 ${requirement.capability_id} 的版本无效`);
      continue;
    }
    const key = `${requirement.capability_id}@${requirement.version}`;
    if (seen.has(key)) {
      problems.push(`依赖重复：${key}`);
      continue;
    }
    seen.add(key);
    if (!text(requirement.reason)) {
      problems.push(`依赖 ${key} 必须说明用途`);
    }
    // A plugin with only declarations calls nothing, so its `consumes` stays empty; its `requires` only decides whether it can be
    // enabled (specs/skill-packs/contract-design.md §3, batch 08 coordinator 2026-11-06).
    if (parsed.kind !== "content" && !consumes.has(requirement.capability_id)) {
      problems.push(`依赖 ${key} 未列入 capabilities.consumes`);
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

/**
 * Declarations that became intakes (contract-design §2.3): a Manifest that still writes one would otherwise be read as declaring nothing,
 * and its plugin would silently stop taking onboarding's folder or the platform's notifications.
 */
function retiredDeclarationProblems(manifest: object): string[] {
  return [
    ...(Reflect.get(manifest, "onboarding") === undefined ? [] : ["onboarding 不再在 Manifest 声明：承接动作上写 intake { accepts: [{ kind: \"code_root\" }] }（或 documents、drafts）"]),
    ...(Reflect.get(manifest, "notifications") === undefined ? [] : ["notifications 不再在 Manifest 声明：接收动作上写 intake { accepts: [{ kind: \"notification\" }] }"]),
  ];
}
