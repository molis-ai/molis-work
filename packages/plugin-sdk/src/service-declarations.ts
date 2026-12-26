import { isRecord } from "./json-value.js";
import { textRefProblems } from "./ui/text-lookup.js";
import { PLUGIN_LOCAL_TOOLS_PERMISSION, type StateMachineDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_VCS_PERMISSION, PLUGIN_VCS_PROGRAMS } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { PLUGIN_REVIEW_DOCUMENT_SHAPES, PLUGIN_REVIEW_PERMISSION_PREFIX } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";
import { defineErrorCodes, WORK_EXECUTOR_PROTOCOL, WORK_EXECUTOR_ROLES, workExecutorRoleOf, type WorkExecutorRole } from "@molis-ai/molis-work-contracts/platform/actions";
import { STATE_RING_FAMILIES } from "@molis-ai/molis-work-contracts/platform/ui";
import { validVersion, isPluginUuid } from "./declaration-problems.js";
import { systemOutputSource } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { eventTypeKey, hostEventType, isReservedEventType, isValidEventTypeId, isValidEventTypeVersion, ownsEventType, type PluginEventsDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-events";
import { isValidPortName, type PluginPortsDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-wiring";

const LOCAL_TOOLS_FIELDS = new Set(["tools", "directories", "custom_executables"]);

const LOCAL_TOOL_ID = /^[a-z][a-z0-9-]*$/u;

/** A bare file name: no separator, no leading dot, no spaces. */
const LOCAL_BINARY = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*$/u;

/** `~/…` or an absolute path; characters that are not part of a plain path are refused. */
const LOCAL_DIRECTORY = /^(?:~\/|\/)[\p{L}\p{M}\p{N}._\/ -]+$/u;

const RUNTIME_FIELDS = new Set(["scope"]);

const LOCAL_ACCESS_FIELDS = new Set(["files", "network", "reason_text"]);

const IMAGE_FIELDS = new Set(["generate_permission"]);

export function imageGenerationDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["image_generation must be an object"];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !IMAGE_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`Unknown fields in image_generation: ${unknown.join(", ")}`);
  const permission = value.generate_permission;
  if (typeof permission !== "string" || !permissions.has(permission)) problems.push("image_generation.generate_permission must name a permission declared in permissions");
  if (!permissions.has("model:invoke")) problems.push("image_generation requires declaring model:invoke in permissions");
  return problems;
}

export function localToolsDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["local_tools must be an object"];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !LOCAL_TOOLS_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`Unknown fields in local_tools: ${unknown.join(", ")}`);
  const { tools, directories } = value;
  if (!Array.isArray(tools) || tools.length === 0) {
    problems.push("local_tools.tools must be a non-empty array of tool declarations");
  } else {
    const seen = new Set<string>();
    for (const tool of tools as unknown[]) {
      if (!isRecord(tool) || Object.keys(tool).some(field => field !== "tool_id" && field !== "binaries")) { problems.push("Each entry in local_tools.tools may only declare tool_id and binaries"); continue; }
      const id = typeof tool.tool_id === "string" && LOCAL_TOOL_ID.test(tool.tool_id) ? tool.tool_id : undefined;
      if (!id) problems.push("local_tools.tools[].tool_id must start with a lowercase letter and contain only lowercase letters, digits, and hyphens");
      else if (seen.has(id)) problems.push(`Duplicate tool_id in local_tools.tools: ${id}`);
      else seen.add(id);
      const names = tool.binaries;
      if (!Array.isArray(names) || names.length === 0
        || names.some(name => typeof name !== "string" || !LOCAL_BINARY.test(name))) {
        problems.push("local_tools.tools[].binaries must be a non-empty array of bare filenames without paths");
      }
    }
  }
  if (directories !== undefined) {
    if (!Array.isArray(directories)
      || directories.some(directory => typeof directory !== "string" || !LOCAL_DIRECTORY.test(directory) || directory.split("/").includes(".."))) {
      problems.push("Each entry in local_tools.directories must start with ~/ or / and contain no '..' segment");
    }
  }
  if (value.custom_executables !== undefined && value.custom_executables !== true) problems.push("local_tools.custom_executables must be true");
  if (!permissions.has(PLUGIN_LOCAL_TOOLS_PERMISSION)) problems.push(`local_tools requires declaring ${PLUGIN_LOCAL_TOOLS_PERMISSION} in permissions`);
  return problems;
}

/** `runtime` says where a plugin runs (PG-011): `scope: "home"` for a package whose registry is the Home's (S-80); absent, once in each partition. */
export function runtimeDeclarationProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["runtime must be an object"];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !RUNTIME_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`Unknown fields in runtime: ${unknown.join(", ")}`);
  if (value.scope !== "home") problems.push('runtime.scope must be "home" (omit runtime for project-scoped plugins)');
  return problems;
}

/**
 * Manifest `local_access` (batch 113): whether the plugin's own code touches this machine's files or network, and why. Only the shape is
 * checked; the one question at install and the grant it records are the Host's.
 */
export function localAccessDeclarationProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["local_access must be an object"];
  const unknown = Object.keys(value).filter(field => !LOCAL_ACCESS_FIELDS.has(field));
  const problems = unknown.length > 0 ? [`Unknown fields in local_access: ${unknown.join(", ")}`] : [];
  if ((value.files !== undefined && typeof value.files !== "boolean") || (value.network !== undefined && typeof value.network !== "boolean")) {
    problems.push("local_access.files and local_access.network must be booleans");
  }
  if (textRefProblems(value.reason_text).length > 0) problems.push("local_access.reason_text must be a text reference explaining why direct local file or network access is needed");
  return problems;
}

/**
 * Manifest `vcs` (batch 109-2): the executor's programs this plugin runs itself, only together with `vcs:run`. `vcs:run` alone is the person's
 * agreement that the plugin drives actions that run git (another plugin's, such as Git's), with no service of its own (batch 113 #2627,
 * coordinator ruling 12-05, not the user's words).
 */
export function vcsDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value) || Object.keys(value).some(field => field !== "programs")) return ["vcs may only declare programs"];
  const programs = value.programs, problems: string[] = [];
  if (!Array.isArray(programs) || programs.length === 0 || programs.some(program => !(PLUGIN_VCS_PROGRAMS as readonly unknown[]).includes(program))
    || new Set(programs).size !== programs.length) {
    problems.push(`vcs.programs must be one or more unique entries from ${PLUGIN_VCS_PROGRAMS.join(", ")}`);
  }
  if (!permissions.has(PLUGIN_VCS_PERMISSION)) problems.push(`vcs requires declaring ${PLUGIN_VCS_PERMISSION} in permissions`);
  return problems;
}

const REVIEW_KIND = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

const REVIEW_KIND_FIELDS = new Set(["kind", "document", "title_text", "writes_workspace", "reconcile_action"]);

/**
 * Manifest `reviews.kinds` (batch 109-2): each kind is the plugin's own, declared once, with its permission `review:<kind>`; a `review:`
 * permission without a declared kind, or a kind without its permission, is refused. The platform knows no kind by name.
 */
export function reviewsDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  const asked = [...permissions].filter(permission => permission.startsWith(PLUGIN_REVIEW_PERMISSION_PREFIX)).map(permission => permission.slice(PLUGIN_REVIEW_PERMISSION_PREFIX.length));
  if (value === undefined) return asked.length ? [`Permissions ${asked.map(kind => PLUGIN_REVIEW_PERMISSION_PREFIX + kind).join(", ")} must be declared in reviews.kinds`] : [];
  if (!isRecord(value) || Object.keys(value).some(field => field !== "kinds")) return ["reviews may only declare kinds"];
  const kinds = value.kinds;
  if (!Array.isArray(kinds) || kinds.length === 0) return ["reviews.kinds must contain at least one entry"];
  const problems: string[] = [], declared = new Set<string>();
  for (const entry of kinds as unknown[]) {
    if (!isRecord(entry) || Object.keys(entry).some(field => !REVIEW_KIND_FIELDS.has(field)) || typeof entry.kind !== "string" || !REVIEW_KIND.test(entry.kind) || entry.kind.length > 64) {
      problems.push("Each entry in reviews.kinds requires a kebab-case kind and may only contain kind, document, title_text, writes_workspace, and reconcile_action");
      continue;
    }
    if (declared.has(entry.kind)) problems.push(`Duplicate kind in reviews.kinds: ${entry.kind}`);
    declared.add(entry.kind);
    if (!(PLUGIN_REVIEW_DOCUMENT_SHAPES as readonly unknown[]).includes(entry.document)) problems.push(`reviews.kinds[${entry.kind}].document must be one of ${PLUGIN_REVIEW_DOCUMENT_SHAPES.join(", ")}`);
    const title = entry.title_text;
    if (!isRecord(title) || Object.keys(title).length !== 1 || typeof title.key !== "string" || !title.key) problems.push(`reviews.kinds[${entry.kind}].title_text must be { key }`);
    if (typeof entry.writes_workspace !== "boolean") problems.push(`reviews.kinds[${entry.kind}].writes_workspace must be a boolean`);
    const reconcile = entry.reconcile_action;
    if (reconcile !== undefined && (!isRecord(reconcile) || typeof reconcile.capability_id !== "string" || Object.keys(reconcile).length !== 1)) {
      problems.push(`reviews.kinds[${entry.kind}].reconcile_action must be { capability_id }`);
    }
    if (!permissions.has(PLUGIN_REVIEW_PERMISSION_PREFIX + entry.kind)) problems.push(`reviews.kinds[${entry.kind}] requires declaring ${PLUGIN_REVIEW_PERMISSION_PREFIX}${entry.kind} in permissions`);
  }
  for (const kind of asked) if (!declared.has(kind)) problems.push(`Permission ${PLUGIN_REVIEW_PERMISSION_PREFIX}${kind} is not declared in reviews.kinds`);
  return problems;
}

/** The services a Manifest's `limits` may set default budgets for, and each one's fields (`PluginLimitsDeclaration`). */
const LIMIT_FIELDS: ReadonlyMap<string, ReadonlySet<string>> = new Map([["source_pull", new Set(["max_items", "max_bytes", "deadline_ms"])]]);

/** The Manifest's `limits`: default budgets by service, each value a positive integer. A service or a field not listed is refused. */
export function limitsDeclarationProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["limits must be an object"];
  const problems: string[] = [];
  for (const [service, declared] of Object.entries(value)) {
    const fields = LIMIT_FIELDS.get(service);
    if (!fields) { problems.push(`Unknown service in limits: ${service}`); continue; }
    if (!isRecord(declared)) { problems.push(`limits.${service} must be an object`); continue; }
    for (const [field, amount] of Object.entries(declared)) {
      if (!fields.has(field)) problems.push(`Unknown field in limits.${service}: ${field}`);
      else if (!Number.isSafeInteger(amount) || (amount as number) <= 0) problems.push(`limits.${service}.${field} must be a positive integer`);
    }
  }
  return problems;
}

export const stateMachineErrors = /* @__PURE__ */ defineErrorCodes("state_machines", {
  declaration_invalid: "invalid",
  state_unknown: "invalid",
  transition_invalid: "conflict",
  state_changed: "conflict",
});

const PLATFORM_MACHINE_ID = /^platform\.[a-z][a-z0-9_-]*\.[a-z][a-z0-9_-]*$/u;

const LOCAL_ID = /^[a-z][a-z0-9_-]*$/u;

const KEYS = new Set(["machine_id", "version", "states", "initial", "terminal"]);

const FAMILIES = new Set<string>(STATE_RING_FAMILIES.map(({ key }) => key));

export function stateMachineLocalId(value: unknown): value is string {
  return typeof value === "string" && LOCAL_ID.test(value);
}

export function stateMachineDeclaration(value: unknown, at: string, pluginId?: string): StateMachineDeclaration {
  const fail = (reason: string): never => { throw stateMachineErrors.declaration_invalid(`${at} ${reason}`, { key: "common.error.invalid" }); };
  if (!isRecord(value)) return fail("must be an object");
  if (Object.keys(value).some(key => !KEYS.has(key))) return fail("contains unknown fields");
  const { machine_id, version, states, initial, terminal } = value;
  if (typeof machine_id !== "string") return fail("has an invalid machine_id");
  const split = machine_id.lastIndexOf("."), owner = machine_id.slice(0, split);
  if (!stateMachineLocalId(machine_id.slice(split + 1)) || (!isPluginUuid(owner) && !(pluginId === undefined && PLATFORM_MACHINE_ID.test(machine_id))))
    return fail("has an invalid machine_id");
  if (pluginId !== undefined && owner !== pluginId) return fail("must prefix machine_id with its own plugin UUID");
  if (!validVersion(version)) return fail("requires a positive integer version");
  if (!isRecord(states)) return fail("requires a mapping of states to families");
  const entries = Object.entries(states);
  if (!entries.length) return fail("requires at least one state");
  if (entries.some(([state, family]) => !stateMachineLocalId(state) || typeof family !== "string" || !FAMILIES.has(family))) return fail("has an invalid state or family");
  const hasState = (state: unknown): state is string => typeof state === "string" && Object.hasOwn(states, state);
  if (!hasState(initial)) return fail("requires a declared initial state");
  if (!Array.isArray(terminal) || terminal.length > entries.length || !Array.from(terminal).every(hasState) || new Set(terminal).size !== terminal.length)
    return fail("requires distinct declared terminal states");
  return Object.freeze({ machine_id, version, states: Object.freeze({ ...states }) as StateMachineDeclaration["states"],
    initial, terminal: Object.freeze([...terminal]) });
}

export function inspectStateMachineDeclarations(value: unknown, pluginId: string): void {
  if (value === undefined) return;
  if (!Array.isArray(value))
    throw stateMachineErrors.declaration_invalid("state_machines must be an array", { key: "common.error.invalid" });
  const seen = new Set<string>();
  for (const [index, item] of value.entries()) {
    const { machine_id } = stateMachineDeclaration(item, `state_machines[${index}]`, pluginId);
    if (seen.has(machine_id)) throw stateMachineErrors.declaration_invalid(`Duplicate state machine ${machine_id}`, { key: "common.error.invalid" });
    seen.add(machine_id);
  }
}

// The shape checks for a Manifest's `ports` and `events` blocks. `parsePluginManifest` is the one caller; they return every
// problem so an author sees the whole contract at once. Moved here from the contracts package (W3-03): they run code, so
// they live with the other Manifest rules in the SDK, and they are not part of the SDK's public exports.

/** Validate one Plugin's port and group declarations. Returns every problem. */
export function inspectPortDeclarations(ports: PluginPortsDeclaration | undefined, pluginId: string): string[] {
  if (!ports) return [];
  const problems: string[] = [];
  const inputs = new Set<string>();
  for (const input of ports.inputs ?? []) {
    if (!isValidPortName(input.port)) {
      problems.push("Invalid input port name");
      continue;
    }
    if (inputs.has(input.port)) {
      problems.push(`Input port is repeated: ${input.port}`);
      continue;
    }
    if (typeof input.artifact_type_id !== "string" || input.artifact_type_id.trim() === "") {
      problems.push(`Input port ${input.port} is missing its artifact type`);
      continue;
    }
    if (!Number.isSafeInteger(input.schema_version) || input.schema_version < 1) {
      problems.push(`Input port ${input.port}: invalid schema_version`);
      continue;
    }
    const source = input.default_source;
    // A platform producer (`system.materials`) is named by its own id, and only with a port it offers; any other id must be a plugin's.
    const system = typeof source?.plugin_id === "string" ? systemOutputSource(source.plugin_id) : undefined;
    if (source !== undefined && (typeof source !== "object" || source === null || typeof source.plugin_id !== "string"
      || (system ? !system.outputs.some(output => output.port === source.port) : !isPluginUuid(source.plugin_id))
      || source.plugin_id === pluginId || !isValidPortName(source.port))) {
      problems.push(`Input port ${input.port}: the default source must give another plugin's UUID and output port name, or an output port of the platform materials service (system.materials)`);
    }
    inputs.add(input.port);
  }

  const outputs = new Set<string>();
  for (const output of ports.outputs ?? []) {
    if (!isValidPortName(output.port)) {
      problems.push("Invalid output port name");
      continue;
    }
    if (outputs.has(output.port)) {
      problems.push(`Output port is repeated: ${output.port}`);
      continue;
    }
    if (typeof output.artifact_type_id !== "string" || output.artifact_type_id.trim() === "") {
      problems.push(`Output port ${output.port} is missing its artifact type`);
      continue;
    }
    if (!Number.isSafeInteger(output.schema_version) || output.schema_version < 1) {
      problems.push(`Output port ${output.port}: invalid schema_version`);
      continue;
    }
    outputs.add(output.port);
  }

  const groups = new Set<string>();
  for (const group of ports.input_groups ?? []) {
    if (typeof group.group_id !== "string" || group.group_id.trim() === "") {
      problems.push("An input group is missing its ID");
      continue;
    }
    if (groups.has(group.group_id)) {
      problems.push(`Input group is repeated: ${group.group_id}`);
      continue;
    }
    groups.add(group.group_id);
    if (group.default !== undefined && typeof group.default !== "boolean") problems.push(`Input group ${group.group_id}: default must be a boolean`);
    if (!Array.isArray(group.ports) || group.ports.length === 0) {
      problems.push(`Input group ${group.group_id} must contain at least one port`);
      continue;
    }
    for (const port of group.ports) {
      if (!inputs.has(port)) {
        problems.push(`Input group ${group.group_id} refers to undeclared input port ${port}`);
      }
    }
  }
  if ((ports.input_groups ?? []).filter(group => group.default === true).length > 1) problems.push("At most one input group can be the default group");
  return problems;
}

/**
 * Validate one Plugin's event declarations against its own identity. Returns
 * every problem so an author sees the whole contract, not the first failure.
 */
export function inspectEventDeclarations(
  pluginId: string,
  events: PluginEventsDeclaration | undefined,
  declaredPermissions: ReadonlySet<string>,
): string[] {
  if (!events) return [];
  const problems: string[] = [];
  const published = new Set<string>();
  for (const item of events.publishes ?? []) {
    if (!isValidEventTypeId(item.event_type_id)) {
      problems.push("A published event is missing a valid type ID");
      continue;
    }
    if (!isValidEventTypeVersion(item.type_version)) {
      problems.push(`Published event ${item.event_type_id}: invalid version`);
      continue;
    }
    if (isReservedEventType(item.event_type_id)) {
      problems.push(`Cannot publish host reserved event ${item.event_type_id}`);
      continue;
    }
    if (!ownsEventType(pluginId, item.event_type_id)) {
      problems.push(`Event ${item.event_type_id} is not in the namespace of ${pluginId}`);
      continue;
    }
    const key = eventTypeKey(item.event_type_id, item.type_version);
    if (published.has(key)) problems.push(`Published event is repeated: ${key}`);
    published.add(key);
  }

  const subscribed = new Set<string>();
  for (const item of events.subscribes ?? []) {
    if (!isValidEventTypeId(item.event_type_id)) {
      problems.push("A subscribed event is missing a valid type ID");
      continue;
    }
    if (!isValidEventTypeVersion(item.type_version)) {
      problems.push(`Subscribed event ${item.event_type_id}: invalid version`);
      continue;
    }
    // A host event (X-6) has one source, the Host, so its subscription names none; a reserved type the Host does not publish
    // is no subscription at all.
    const host = isReservedEventType(item.event_type_id);
    if (host && item.from_plugin_ids !== undefined) {
      problems.push(`Subscription to host event ${item.event_type_id} takes no source plugin: only the host emits it`);
      continue;
    }
    const hostType = host ? hostEventType(item.event_type_id, item.type_version) : undefined;
    if (host && !hostType) {
      problems.push(`The host has no event ${eventTypeKey(item.event_type_id, item.type_version)}`);
      continue;
    }
    // A broadcast goes to every subscriber that holds its permission (S-54), so the author declares it up front; the Host still
    // checks the grant at delivery.
    if (hostType?.permission && !declaredPermissions.has(hostType.permission)) {
      problems.push(`Subscribing to host event ${eventTypeKey(item.event_type_id, item.type_version)} requires declaring permission ${hostType.permission}`);
      continue;
    }
    if (!host && (!Array.isArray(item.from_plugin_ids) || item.from_plugin_ids.length === 0)) {
      problems.push(`Subscription to ${item.event_type_id} must name its source plugins explicitly`);
      continue;
    }
    const sources = new Set<string>();
    let ok = true;
    for (const source of item.from_plugin_ids ?? []) {
      if (typeof source !== "string" || source.trim() === "" || source.includes("*")) {
        problems.push(`Subscription to ${item.event_type_id}: invalid source declaration`);
        ok = false;
        break;
      }
      if (sources.has(source)) {
        problems.push(`Subscription to ${item.event_type_id}: source is repeated: ${source}`);
        ok = false;
        break;
      }
      sources.add(source);
    }
    if (!ok) continue;
    const key = eventTypeKey(item.event_type_id, item.type_version);
    if (subscribed.has(key)) problems.push(`Subscribed event is repeated: ${key}`);
    subscribed.add(key);
  }
  return problems;
}

// The checks a work executor's actions get (PG-036): each role action as its role fixes it, and a group that takes on any role takes
// on every role, once each. The protocol itself (roles, types, schemas, `defineWorkExecutorActions`) is in the contracts package, like
// the four protocols `source-declarations.ts` checks; these checks are not part of the SDK's public exports.

const TYPES: ReadonlySet<string> = new Set(WORK_EXECUTOR_ROLES.flatMap(name => [WORK_EXECUTOR_PROTOCOL[name].input_type, WORK_EXECUTOR_PROTOCOL[name].output_type]));

const roleOf = (action: Record<string, unknown>) => workExecutorRoleOf(action as { input_type?: string; output_type?: string });

/** One definition: a role action has both of its role's types and schemas, the role's operation and kind, project scope, and `user` among its audiences. */
export function workExecutorDeclarationProblems(key: string, action: Record<string, unknown>, operation: unknown, fits: (actual: unknown, expected: Record<string, unknown>, input: boolean) => boolean): string[] {
  if (!TYPES.has(String(action.input_type)) && !TYPES.has(String(action.output_type))) return [];
  const name = roleOf(action), contract = name ? WORK_EXECUTOR_PROTOCOL[name] : null;
  // The Assistant calls every role as the local person; a role closed to `user` could never be called.
  const openToUser = Array.isArray(action.audiences) && (action.audiences as unknown[]).includes("user");
  if (!contract || operation !== contract.operation || action.kind !== (contract.operation === "query" ? "query" : "operation") || action.scope !== "project" || !openToUser
    || !fits(action.input_schema, contract.input_schema as Record<string, unknown>, true) || !fits(action.output_schema, contract.output_schema as Record<string, unknown>, false)) {
    return [`Action ${key} does not satisfy work executor protocol v1: it needs input and output types and canonical schemas of the same role, a query or command matching the role, project scope, and openness to the local user`];
  }
  return [];
}

/** One group (a Manifest's actions, one registration): taking on any role means publishing each role exactly once, so no directory shows half an executor. */
export function workExecutorSetProblems(actions: readonly { readonly action: Record<string, unknown> }[]): string[] {
  const roles = actions.map(entry => roleOf(entry.action)).filter((name): name is WorkExecutorRole => name !== null);
  if (!roles.length) return [];
  const missing = WORK_EXECUTOR_ROLES.filter(name => !roles.includes(name));
  const twice = WORK_EXECUTOR_ROLES.filter(name => roles.filter(entry => entry === name).length > 1);
  if (!missing.length && !twice.length) return [];
  return [`A work executor must publish all roles at once, one action per role: ${[...missing.map(name => `missing ${name}`), ...twice.map(name => `${name} repeated`)].join(", ")}`];
}
