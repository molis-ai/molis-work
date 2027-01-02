import { judgmentRulePrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { directoryWordProblems } from "./ui/plugin-locales.js";
import { declaresOnly, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isReservedCapability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { knownPluginSyncFields, parsePluginSyncDeclaration } from "./plugin-sync.js";
import { SURFACE_BROWSER_PERMISSION, type PluginDeclarationProblem, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { UI_HOME_VIEW_HEIGHTS, UI_VIEW_SLOTS } from "@molis-ai/molis-work-contracts/platform/ui";
import { isMemoryPluginScene } from "@molis-ai/molis-work-contracts/services/memory";
import { inspectActionCrossReferences } from "./action-cross-references.js";
import { inspectActionDeclarations } from "./action-declarations.js";
import { draftTextOwner } from "./ui/text-lookup.js";
import { readManifestRefreshFields } from "./manifest-advisories.js";
import { withAudiences } from "./open-actions.js";
import { inspectAgentDeclaration, takesWorkProblems } from "./agent-declarations.js";
import { inspectDeclarationsOnly } from "./declaration-problems.js";
import { quoted, refuseDeclarations } from "./declaration-problems.js";
import { inspectSkillDeclarations } from "./skill-declarations.js";
import { validateAdoptsDeclaration, validateSettingsDeclaration } from "./settings.js";
import { isCodedFailure } from "./errors.js";
import { isNonBlankText as text, isRecord } from "./json-value.js";
import { artifactDeclarationProblems } from "./host-declarations.js";
import { backgroundDeclarationProblems } from "./host-declarations.js";
import { attentionDeclarationProblems, attentionSyncDeclarationProblems } from "./host-declarations.js";
import { memoryDeclarationProblems, notificationDeclarationProblems, readGroupDeclarationProblems } from "./host-declarations.js";
import { validatePresentationDeclaration } from "./presentation-declaration.js";
import { connectionDeclarationProblems } from "./host-declarations.js";
import { databaseDeclarationProblems, movedDeclarationProblems } from "./database-declarations.js";
import { integrationDeclarationProblems, validServiceAction } from "./integration-declarations.js";
import { ownerFilesDeclarationProblems } from "./host-declarations.js";
import { imageGenerationDeclarationProblems, limitsDeclarationProblems, localAccessDeclarationProblems, localToolsDeclarationProblems, reviewsDeclarationProblems, runtimeDeclarationProblems, vcsDeclarationProblems } from "./service-declarations.js";
import { inspectContextDeclarations } from "./source-declarations.js";
import { localeDeclarationProblems } from "./host-declarations.js";
import { inspectEventDeclarations, inspectPortDeclarations } from "./service-declarations.js";
import { pageRouteProblems } from "./routes.js";
import { subjectContextProblems } from "./subject-pages.js";
import { settingsReadActions, stageDataPlacementProblems, uiIconDeclarationProblems, viewPlacementProblems } from "./view-placement-declarations.js";
import { fileHandlerDeclarationProblems } from "./host-declarations.js";
import { observationDeclarationProblems } from "./host-declarations.js";
import { isPluginUuid } from "./declaration-problems.js";
import { isPluginOrPlatformId } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { partitionDeclarationProblems } from "./partition-declarations.js";
import { inspectStateMachineDeclarations } from "./service-declarations.js";
import { uiHelpDeclarationProblems } from "./ui/on-demand-help.js";



const ROUTE_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const PERMISSION_ENTRY_KEYS: ReadonlySet<string> = new Set(["permission", "reason", "reason_text", "origins"]);
// Adding or removing a contract field must also update the wire validator.
const MANIFEST_FIELDS = {
  actions: true, adopts: true, agent: true, artifacts: true, attention: true, background: true,
  badges: true, blueprint: true, capabilities: true, connection_services: true, connections: true, databases: true,
  dependencies: true, entrypoints: true, events: true, file_handlers: true, home: true, image_generation: true,
  integrations: true, limits: true, local_access: true, local_tools: true, mainline: true, market: true,
  judgment_uses: true, memory: true, memory_scene: true, methods: true, name: true, name_text: true, notifications: true, observation: true, overview_projection: true,
  owner_files: true, permissions: true, person_settings: true, plugin_uuid: true, ports: true, presentation: true,
  process_items: true, prompts: true, publisher: true, push: true, realtime: true, read_groups: true, requires: true, reviews: true, routes: true,
  runtime: true, settings_entries: true, source_presentations: true, state_machines: true, summary: true,
  summary_text: true, supersedes: true, sync: true, ui: true, vcs: true,
} satisfies Record<keyof PluginManifest, true>;

/** The same Manifest, each action saying who may call it; itself where all of them do. */
function withOpenActions(manifest: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(manifest.actions)) return manifest;
  const actions = manifest.actions.map(withAudiences);
  return actions.some((action, index) => action !== (manifest.actions as unknown[])[index]) ? { ...manifest, actions } : manifest;
}

/**
 * Validate the public wire shape before authors or tools use any Manifest fields. Reading a Manifest records nothing: each of its declarations
 * checks its words against the Manifest's own prefix (`pluginTextOwner`), so a package that has not passed its identity checks yet cannot change
 * whose words are whose by being read (S-84).
 */
export function parsePluginManifest(input: unknown): PluginManifest {
  const manifest = withOpenActions(record(input, "Manifest"));
  for (const field of Object.keys(manifest)) {
    if (!Object.hasOwn(MANIFEST_FIELDS, field)) {
      const label = quoted(field);
      throw pluginErrors.manifest_invalid(`Unknown top-level Manifest field: ${label}`, { key: "common.plugin-manifest.unknown-top-level-field", args: { field: label } },
        { reason: "unknown_field", field });
    }
  }
  const publisher = manifest.publisher === undefined ? undefined : record(manifest.publisher, "publisher");
  // A plugin's UUID, or a platform part's `system.<name>` (lower-case letters, digits and hyphens): the id stands in routes and file names.
  if (!text(manifest.plugin_uuid) || !isPluginOrPlatformId(manifest.plugin_uuid)
    || !text(manifest.name) || (publisher !== undefined && !text(publisher.publisher_id))) {
    throw pluginErrors.manifest_invalid("Invalid plugin identity, publisher or name", { key: "common.error.invalid" });
  }
  if (!Array.isArray(manifest.entrypoints)) throw pluginErrors.entrypoint_missing("Plugin entrypoints must be an array", { key: "common.error.invalid" });
  // A plugin with only declarations is held to its own list of keys first, so a key it may not write is refused by name.
  if (declaresOnly(manifest)) { const problems = inspectDeclarationsOnly(manifest); if (problems.length) refuseDeclarations(problems); }
  inspectOptionalDeclarations(manifest);
  inspectStateMachineDeclarations(manifest.state_machines, manifest.plugin_uuid);
  inspectPresentation(manifest);
  if (manifest.memory_scene !== undefined && !isMemoryPluginScene(manifest.memory_scene)) {
    invalid("Invalid or reserved memory_scene");
  }
  if (manifest.supersedes !== undefined) {
    if (!text(manifest.supersedes) || !isPluginUuid(manifest.supersedes) || manifest.supersedes === manifest.plugin_uuid) {
      invalid("supersedes must name a different plugin UUID");
    }
  }
  const deployments = new Set<string>();
  for (const value of manifest.entrypoints) {
    const entry = record(value, "entrypoint");
    if ((entry.deployment !== "local" && entry.deployment !== "server")
      || !text(entry.entrypoint) || deployments.has(entry.deployment)) {
      throw pluginErrors.entrypoint_missing("Expected one valid entrypoint per deployment", { key: "common.error.invalid" });
    }
    deployments.add(entry.deployment);
  }
  if (!Array.isArray(manifest.permissions)) {
    throw pluginErrors.permission_invalid("Plugin permissions must be an array", { key: "common.error.invalid" });
  }
  const permissions = new Set<string>();
  for (const value of manifest.permissions) {
    const permission = record(value, "permission");
    if (!text(permission.permission) || !text(permission.reason) || permissions.has(permission.permission)) {
      throw pluginErrors.permission_invalid("Plugin permissions must be unique and include a reason", { key: "common.error.invalid" });
    }
    // Install means grant (user decision 2026-11-28): every declared permission is in effect once installed, so none is optional.
    if (Object.hasOwn(permission, "required")) throw pluginErrors.permission_invalid("Plugin permissions no longer accept required", { key: "common.error.invalid" });
    const unknownPermissionKeys = Object.keys(permission).filter(key => !PERMISSION_ENTRY_KEYS.has(key));
    if (unknownPermissionKeys.length > 0) {
      throw pluginErrors.permission_invalid(`Unknown permission fields: ${unknownPermissionKeys.join(", ")}`, { key: "common.error.invalid" });
    }
    // A capability only the platform writes (a person's stored allow, a directory, a space, a platform service) is never a Manifest line: the
    // install sheet's agreement and the person's settings give it, so a Manifest cannot grant it to itself.
    // Read as written but compared as the platform keys it, so a leading space or another letter case is no way past (security review 12-05).
    if (isReservedCapability(permission.permission.trim().toLowerCase())) throw pluginErrors.permission_invalid(`Reserved capability ${permission.permission} requires platform consent`, { key: "common.error.invalid" });
    permissions.add(permission.permission);
    if (permission.permission === SURFACE_BROWSER_PERMISSION) {
      // Coarse and exact, like a site rule: a path or query would make the declaration say less than it allows.
      if (!Array.isArray(permission.origins) || permission.origins.length === 0 || permission.origins.some(origin => !isWebOrigin(origin))) {
        throw pluginErrors.permission_invalid("surface:browser requires complete origins without paths, queries or fragments", { key: "common.error.invalid" });
      }
    } else if (permission.origins !== undefined) {
      throw pluginErrors.permission_invalid("Only surface:browser accepts origins", { key: "common.error.invalid" });
    }
  }
  const databaseProblems = databaseDeclarationProblems(manifest.databases, permissions);
  if (databaseProblems.length > 0) invalid("Invalid database declarations", databaseProblems);
  const serviceProblems = [...ownerFilesDeclarationProblems(manifest.owner_files, permissions),
    ...imageGenerationDeclarationProblems(manifest.image_generation, permissions), ...localToolsDeclarationProblems(manifest.local_tools, permissions),
    ...vcsDeclarationProblems(manifest.vcs, permissions), ...reviewsDeclarationProblems(manifest.reviews, permissions),
    ...runtimeDeclarationProblems(manifest.runtime), ...localAccessDeclarationProblems(manifest.local_access), ...limitsDeclarationProblems(manifest.limits)];
  if (serviceProblems.length > 0) invalid("Invalid service declarations", serviceProblems);
  if (manifest.capabilities !== undefined) {
    const capabilities = record(manifest.capabilities, "capabilities");
    if (Object.hasOwn(capabilities, "consumes")) invalid("capabilities.consumes is obsolete");
    strings(capabilities.provides, "capabilities.provides");
  }
  for (const field of ["artifacts", "process_items"] as const) {
    if (field === "process_items" && manifest.process_items === undefined) continue;
    const declared = record(manifest[field], field);
    for (const key of ["produces", "consumes"] as const) {
      const types = declared[key];
      if (!Array.isArray(types)) invalid(`${field}.${key} must be an array`);
      for (const value of types) {
        const type = record(value, `${field}.${key}`);
        if (!text(type.artifact_type_id) || typeof type.schema_version !== "number"
          || !Number.isSafeInteger(type.schema_version) || type.schema_version < 1) {
          invalid("Expected a type ID and positive integer schema_version");
        }
        if ((field !== "artifacts" || key !== "produces") && Object.hasOwn(type, "title_text")) {
          invalid("title_text is only allowed on artifacts.produces");
        }
        // Only a producer may let a person copy its type out of the project (Shelf), and only by writing `true`.
        if (key === "consumes" && Object.hasOwn(type, "copy_out")) invalid(`${field}.consumes cannot declare copy_out`);
        if (key === "produces" && type.copy_out !== undefined && type.copy_out !== true) invalid(`${field}.produces.copy_out must be true`);
      }
    }
  }
  const ui = record(manifest.ui, "ui");
  strings(ui.contributions, "ui.contributions");
  if (Object.hasOwn(ui, "messages")) {
    throw pluginErrors.declaration_invalid("ui.messages is obsolete. Use ui.locales", { key: "common.error.invalid" });
  }
  if (Object.hasOwn(ui, "translations")) {
    throw pluginErrors.declaration_invalid("ui.translations is obsolete. Use ui.locales", { key: "common.error.invalid" });
  }
  if (ui.commands !== undefined) throw pluginErrors.declaration_invalid("ui.commands is obsolete", { key: "common.error.invalid" });

  const parsed = manifest as unknown as PluginManifest;
  assertDeclarations(parsed, ui);
  const directory = directoryWordProblems(parsed);
  if (directory.length) throw Object.assign(pluginErrors.declaration_invalid("Invalid directory text declarations", { key: "common.error.invalid" }), { cause: directory });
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
    if (isCodedFailure(error)) throw pluginErrors.manifest_invalid("Invalid plugin sync declaration", { key: "common.error.invalid" }, (error as { details?: Record<string, unknown> }).details);
    throw error;
  }
}


/** What the market and the page heading show (W5-02 B2): `summary` is non-empty once trimmed. */
function inspectPresentation(manifest: Record<string, unknown>): void {
  const summary = typeof manifest.summary === "string" ? manifest.summary.trim() : null;
  if (manifest.summary !== undefined && !summary) invalid("summary must be nonempty text");
  if (Object.hasOwn(manifest, "name_en")) invalid("Use name_text instead of name_en");
}

function blueprintDeclarationProblems(manifest: PluginManifest, ui: Record<string, unknown>): PluginDeclarationProblem[] {
  const blueprint: unknown = manifest.blueprint;
  if (blueprint === undefined) return [];
  if (!declaresOnly(manifest)) return [{ path: "blueprint", code: "plugin.declaration.blueprint_code_forbidden", reason: "Only declaration-only plugins (without code entrypoints) may declare blueprint" }];
  if (!isRecord(blueprint) || !Array.isArray(blueprint.locales)) {
    return [{ path: "blueprint", code: "plugin.declaration.blueprint_invalid", reason: "blueprint requires a locales array (use [] for a single language)" }];
  }
  const locales = ui.locales;
  if (!isRecord(locales) || !Array.isArray(locales.available)) return [{ path: "blueprint", code: "plugin.declaration.blueprint_locales_missing", reason: "blueprint requires declaring ui.locales" }];
  const seen = new Set<string>(), problems: PluginDeclarationProblem[] = [];
  for (const [index, locale] of (blueprint.locales as unknown[]).entries()) {
    if (typeof locale !== "string" || !locales.available.includes(locale) || locale === locales.default || seen.has(locale)) {
      problems.push({ path: `blueprint.locales[${index}]`, code: "plugin.declaration.blueprint_locale_invalid", reason: "blueprint locale must be in ui.locales.available, unique, and not the default locale" });
    } else seen.add(locale);
  }
  return problems;
}

function assertDeclarations(parsed: PluginManifest, ui: Record<string, unknown>): void {
  const problems: Array<string | PluginDeclarationProblem> = [];
  // The checks below that bind a text reference read the plugin's own prefix, in scope while the Manifest is read (`parsePluginManifest`).
  const textOwner = draftTextOwner(parsed);
  const resultOwnerScope = textOwner ? { owner: textOwner.owner, prefix: textOwner.prefix } : undefined;
  problems.push(...inspectActionDeclarations(parsed.actions, parsed.judgment_uses, resultOwnerScope), ...inspectActionCrossReferences(parsed.actions));
  // What is called inside an action for the person alone is left out of the work records as well, which is not for a plugin to ask.
  for (const item of Array.isArray(parsed.actions) ? parsed.actions as { capability_id?: unknown; action?: { person_only?: unknown } }[] : []) {
    if (item?.action?.person_only !== undefined) problems.push(`Action ${String(item.capability_id)} cannot declare person_only: only the platform does`);
  }
  const declaredPermissions = new Set(parsed.permissions.map(p => p.permission));
  const hasGitPushReview = Boolean(parsed.vcs?.programs?.includes("git") && parsed.reviews?.kinds?.some(entry => entry.writes_workspace));
  for (const action of Array.isArray(parsed.actions) ? parsed.actions : []) {
    if (action?.action?.account !== undefined && !validServiceAction(action, parsed.connection_services))
      problems.push(`Invalid service account declaration for ${action.capability_id}`);
    if (isRecord(action?.action?.to_repository) && "folder" in action.action.to_repository && !hasGitPushReview)
      problems.push(`Action ${action.capability_id} to_repository.folder requires declaring vcs.programs (including "git") and a workspace-writing reviews.kinds entry`);
    for (const permission of Array.isArray(action?.action?.permissions) ? action.action.permissions : []) {
      if (!declaredPermissions.has(permission)) problems.push(`Action ${action.capability_id} uses undeclared permission ${permission}`);
    }
  }
  for (const use of Array.isArray(parsed.judgment_uses) ? parsed.judgment_uses : []) {
    const rule = use?.default_rule;
    if (typeof rule?.function_key === "string" && Array.isArray(parsed.prompts)) {
      const { prompt_id } = judgmentRulePrompt(rule.function_key, rule.instructions);
      if (parsed.prompts.some(prompt => prompt?.prompt_id === prompt_id)) problems.push(`Prompt ${prompt_id} collides with a default rule prompt_id`);
    }
  }
  problems.push(...inspectPortDeclarations(parsed.ports, parsed.plugin_uuid));
  problems.push(...inspectEventDeclarations(parsed.plugin_uuid, parsed.events, declaredPermissions));
  problems.push(...inspectAgentDeclaration(
    parsed.agent,
    parsed.prompts,
    parsed.actions,
    parsed.person_settings,
  ));
  problems.push(...takesWorkProblems(parsed, declaredPermissions));
  problems.push(...inspectSkillDeclarations(parsed.methods));
  // A role's Skills are read from the shared catalog by its rounds, under the Plugin's own grant.
  if (parsed.agent?.roles?.some(role => role.skills?.length) && !declaredPermissions.has("skills:read")) {
    problems.push("Roles declaring skills (agent.roles[].skills) require skills:read permission");
  }
  problems.push(...uiIconDeclarationProblems(ui.icon, "ui.icon"));
  problems.push(...inspectViewDeclarations(parsed, ui));
  problems.push(...fileHandlerDeclarationProblems(parsed));
  problems.push(...observationDeclarationProblems(parsed));
  problems.push(...pageRouteProblems(parsed));
  problems.push(...subjectContextProblems(parsed));
  problems.push(...localeDeclarationProblems(parsed));
  problems.push(...uiHelpDeclarationProblems(parsed));
  problems.push(...validateSettingsDeclaration(parsed), ...validateAdoptsDeclaration(parsed), ...blueprintDeclarationProblems(parsed, ui));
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
  problems.push(...notificationDeclarationProblems(parsed.notifications));
  problems.push(...memoryDeclarationProblems(parsed.memory, parsed.plugin_uuid));
  problems.push(...validatePresentationDeclaration(parsed));
  problems.push(...partitionDeclarationProblems(parsed));
  problems.push(...movedDeclarationProblems(parsed));
  if (problems.length) refuseDeclarations(problems);
}

function inspectViewDeclarations(parsed: PluginManifest, ui: Record<string, unknown>): string[] {
  const views = parsed.ui.views;
  if (views === undefined) return [];
  if (!Array.isArray(ui.views)) return ["ui.views must be an array"];
  const problems: string[] = [];
  const contributions = new Set(parsed.ui.contributions);
  const readables = settingsReadActions(parsed);
  const declaredActions = new Set((Array.isArray(parsed.actions) ? parsed.actions : []).filter(isRecord).map(action => action.capability_id).filter(text));
  const seen = new Set<string>();
  for (const view of views) {
    if (!text(view.view_id)) {
      problems.push("View is missing view_id");
      continue;
    }
    if (seen.has(view.view_id)) {
      problems.push(`Duplicate view: ${view.view_id}`);
      continue;
    }
    seen.add(view.view_id);
    if (!UI_VIEW_SLOTS.includes(view.slot)) {
      problems.push(`View ${view.view_id} has invalid slot`);
    }
    if (view.context_binding !== undefined && (view.slot !== "side" || view.context_binding !== "focused-object")) {
      problems.push(`View ${view.view_id} context_binding only supports focused-object on side views`);
    }
    if (view.home_height !== undefined && (view.slot !== "home" || !UI_HOME_VIEW_HEIGHTS.includes(view.home_height))) {
      problems.push(`View ${view.view_id} home_height must be ${UI_HOME_VIEW_HEIGHTS.join(", ")} on a home view`);
    }
    if (!text(view.title)) problems.push(`View ${view.view_id} is missing title`);
    const contributionId = view.contribution_id ?? `${parsed.plugin_uuid}.${view.view_id}`;
    if (!contributions.has(contributionId)) {
      problems.push(`View ${view.view_id} contribution ${contributionId} is not declared in ui.contributions`);
    }
    problems.push(...viewPlacementProblems(view, readables, declaredActions));
  }
  problems.push(...stageDataPlacementProblems(views));
  for (const view of views) {
    if (view.opens_items !== undefined && typeof view.opens_items !== "boolean") problems.push(`View ${view.view_id} opens_items must be a boolean`);
    else if (view.opens_items === true && view.slot !== "side") problems.push(`View ${view.view_id} opens_items is only allowed on side views`);
  }
  if (views.filter((view) => view.opens_items === true).length > 1) problems.push("At most one view per plugin may set opens_items");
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
      problems.push("Route is missing route_id");
      continue;
    }
    if (seenIds.has(route.route_id)) {
      problems.push(`Duplicate route: ${route.route_id}`);
      continue;
    }
    seenIds.add(route.route_id);
    if (!ROUTE_METHODS.includes(route.method)) {
      problems.push(`Route ${route.route_id} has invalid method`);
    }
    if (!text(route.path) || !route.path.startsWith("/") || route.path.includes("..")) {
      problems.push(`Route ${route.route_id} has invalid path`);
      continue;
    }
    const key = `${route.method} ${route.path}`;
    if (seenPaths.has(key)) problems.push(`Duplicate route path: ${key}`);
    seenPaths.add(key);
    if (route.permission !== undefined && !permissions.has(route.permission)) {
      problems.push(`Route ${route.route_id} requires undeclared permission ${route.permission}`);
    }
    if (route.max_body_bytes !== undefined && !(Number.isSafeInteger(route.max_body_bytes) && route.max_body_bytes > 0 && route.max_body_bytes <= MAX_ROUTE_BODY_BYTES)) {
      problems.push(`Route ${route.route_id} max_body_bytes must be between 1 and ${MAX_ROUTE_BODY_BYTES}`);
    }
    if (route.stream !== undefined && !(route.stream === "ndjson" && route.method === "POST")) {
      problems.push(`Route ${route.route_id} stream is invalid (only POST may declare "ndjson")`);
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
      problems.push("Requirement is missing capability_id");
      continue;
    }
    const key = `${requirement.capability_id}`;
    if (seen.has(key)) {
      problems.push(`Duplicate requirement: ${key}`);
      continue;
    }
    seen.add(key);
    if (!text(requirement.reason)) {
      problems.push(`Requirement ${key} must include a reason`);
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
    problems.push("Output ports require declaring artifact:write permission");
  }
  if (ports.inputs.length > 0 && !permissions.has("artifact:read")) {
    problems.push("Input ports require declaring artifact:read permission");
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
    if (recorded.has(key)) problems.push(`Type ${key} cannot be both an artifact and a process item`);
  }
  for (const output of ports.outputs) {
    const key = typeKey(output.artifact_type_id, output.schema_version);
    if (!produces.has(key)) {
      problems.push(`Output port ${output.port} type ${key} is missing from artifacts.produces and process_items.produces`);
    }
  }
  for (const port of ports.inputs) {
    const key = typeKey(port.artifact_type_id, port.schema_version);
    if (!consumes.has(key)) {
      problems.push(`Input port ${port.port} type ${key} is missing from artifacts.consumes and process_items.consumes`);
    }
  }
  return problems;
}

function isWebOrigin(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try { const url = new URL(value); return (url.protocol === "https:" || url.protocol === "http:") && url.origin === value; } catch { return false; }
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) invalid(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function strings(value: unknown, label: string): void {
  if (!Array.isArray(value) || !value.every(text)) invalid(`${label} must be an array of nonempty strings`);
}

function invalid(message: string, problems?: readonly string[]): never {
  const error = pluginErrors.manifest_invalid(message, { key: "common.error.invalid" });
  if (problems) error.cause = problems;
  throw error;
}
