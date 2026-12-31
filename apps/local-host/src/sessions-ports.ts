import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { RUN_MATERIAL_BYTES, type AgentOnDemandTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import {
  EXTERNAL_SESSION_NATIVE_ID_PATTERN,
  externalTool,
  type ExternalToolEntry,
  type ExternalToolId,
  type ExternalToolPath,
} from "@molis-ai/molis-work-contracts/platform/external-tools";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { ExternalSessionConnectionChoice } from "@molis-ai/molis-work-contracts/services/sessions";
import {
  EXTERNAL_SESSION_FILE_MAX_BYTES,
  externalSessionConnectionRoute,
  sessionsErrors,
} from "@molis-ai/molis-work-contracts/services/sessions";
import type { PrologueStructuredRequest } from "@molis-ai/molis-work-service-agent-host";
import { ProgramStopped, runProgram } from "@molis-ai/molis-work-host-base";
import { inheritableEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { hostSearchPath, LOCAL_SEARCH_PATH_SYNTAX, resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";
import {
  createCodexProtocolsPort,
  createSessionControlPort,
  createSessionFilesPort,
  identifySessionDirectory,
  identifySessionDirectoryAsync,
  sourceFailure,
  type SessionAttributionSuggester,
  type SessionHandoffPort,
  type SessionCommandResult,
  type SessionDirectoryIdentity,
  type SessionProjectSnapshot,
  type SessionServiceRequest,
  type SessionServiceResponse,
  type SessionSuggestDraft,
  type SessionSuggestDraftItem,
  type SessionSuggestInput,
  type SessionsPorts,
} from "@molis-ai/molis-work-service-sessions";
import { SESSIONS_HANDOFF, SESSIONS_SUGGEST } from "./agent-definitions/system-prompts.js";
import { materialPrompt, promptRequest } from "./agent-definitions/instructions.js";
import { integrationRegistryFor } from "./integration-registry.js";
import {
  cliCall, connectorCli, ConnectorCliError, type ConnectorProtocolConfiguration, readCliIdentity, refreshRefused, withConnectorConnections,
  withConnectorProtocols,
} from "@molis-ai/molis-work-service-connectors";
import { hostTextGeneration, type HostTextGeneration } from "@molis-ai/molis-work-service-models";
import { homePermissionServiceFor, onHomePermissionRevoked } from "./permission-host.js";
import { PRODUCT_VERSION } from "./product-version.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

// R8 L5-16: the external tool session command's stdout/stderr is whole in host memory before it is parsed. A session a command tells may be as long as one in a file.
const COMMAND_MAX_BUFFER_BYTES = EXTERNAL_SESSION_FILE_MAX_BYTES;
// R8 L5-16: the Host buffers the external tool version probe's stdout/stderr whole in host memory.
const VERSION_MAX_BUFFER_BYTES = 256 * 1024;

interface CliProtocolRecord extends ConnectorProtocolConfiguration {
  protocol: "cli";
  fingerprint: string;
  binary: string;
}

export interface HostSessionsOptions {
  homeRoot?: string;
  env?: NodeJS.ProcessEnv;
  commandPath?: string;
  clock?: () => Date;
  textGeneration?: () => HostTextGeneration | undefined;
  onGitFileRead?: (filePath: string) => void;
  ports?: Partial<SessionsPorts>;
}

function declaredReadTemplates(tool: ExternalToolEntry): readonly (readonly string[])[] {
  const templates: (readonly string[])[] = [];
  for (const route of [tool.sessions.discover, tool.sessions.list, tool.sessions.read, tool.sessions.search, tool.sessions.running]) {
    if (route && route.via === "command") templates.push(route.argv, ...(route.older ? [route.older.argv] : []));
  }
  return templates;
}

function matchesTemplateArg(templateArg: string, actualArg: string): boolean {
  if (actualArg.includes("\0")) return false;
  if (templateArg === "{session_id}") {
    return !actualArg.startsWith("-") && EXTERNAL_SESSION_NATIVE_ID_PATTERN.test(actualArg);
  }
  if (templateArg === "{query}") {
    const trimmed = actualArg.trim();
    return trimmed.length > 0 && actualArg.length <= 400 && !trimmed.startsWith("-");
  }
  return templateArg === actualArg;
}

/** S-sessions-read-only-commands: verifies `argv` comes strictly from declared read-only routes in `EXTERNAL_TOOLS`. */
export function assertReadOnlyToolArgv(tool: ExternalToolEntry, argv: readonly string[]): void {
  const matched = declaredReadTemplates(tool).some(
    template => template.length === argv.length && template.every((arg, index) => matchesTemplateArg(arg, argv[index]!)),
  );
  if (!matched) {
    throw sessionsErrors.not_allowed("Session command is not a registered read-only command", { key: "common.error.forbidden" });
  }
}

function declaredEnvKeysForTool(tool: ExternalToolEntry): string[] {
  const keys = new Set<string>();
  const collect = (spec: ExternalToolPath | null | undefined): void => {
    if (spec?.env) keys.add(spec.env);
  };
  collect(tool.data_root);
  for (const route of [tool.sessions.discover, tool.sessions.list, tool.sessions.read]) {
    if (route && "root" in route) collect(route.root);
  }
  if (externalSessionConnectionRoute(tool)?.via === "cli") {
    keys.add("GH_CONFIG_DIR");
    keys.add("GH_HOST");
  }
  return [...keys];
}

function minimalToolEnv(
  tool: ExternalToolEntry,
  homeRoot: string,
  searchPath: string,
  sourceEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { PATH: searchPath, HOME: homeRoot, NO_COLOR: "1" };
  const inherited = inheritableEnvironment(sourceEnv, LOCAL_SEARCH_PATH_SYNTAX);
  for (const safeKey of ["USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "SystemRoot", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_DATA_HOME"]) {
    const val = inherited[safeKey];
    if (typeof val === "string" && !val.includes("\0")) out[safeKey] = val;
  }
  for (const toolKey of declaredEnvKeysForTool(tool)) {
    const val = inherited[toolKey];
    if (typeof val === "string" && !val.includes("\0")) out[toolKey] = val;
  }
  return out;
}

async function resolveVerifiedToolBinary(
  tool: ExternalToolEntry,
  explicitCommand: string | undefined,
  homeRoot: string,
  searchPath: string,
  sourceEnv: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<{ binary: string; env: NodeJS.ProcessEnv; version: string }> {
  signal.throwIfAborted();
  const candidates = explicitCommand
    ? [explicitCommand]
    : (tool.detect?.commands?.length ? tool.detect.commands : tool.terminal ? [tool.terminal.command] : []);
  const found = candidates.map(name => resolveLocalExecutable(name, searchPath)).find(Boolean);
  if (!found) {
    throw sourceFailure("tool_missing", "External tool executable missing", false);
  }

  let realBinary: string;
  try {
    realBinary = await fs.realpath(found);
  } catch {
    throw sourceFailure("tool_missing", "Cannot resolve external tool executable", false);
  }

  if (tool.detect?.real_path_pattern && !new RegExp(tool.detect.real_path_pattern, "u").test(realBinary)) {
    throw sourceFailure("tool_missing", "External tool executable does not match the verified distribution", false);
  }

  const childEnv = minimalToolEnv(tool, homeRoot, searchPath, sourceEnv);
  let version = "";
  if (tool.detect?.version_argv && tool.detect.version_pattern) {
    let versionOut = "";
    try {
      const { stdout, stderr } = await runProgram({ program: realBinary, argv: tool.detect.version_argv, cwd: homeRoot, env: childEnv,
        output_limit: VERSION_MAX_BUFFER_BYTES, signal });
      versionOut = `${stdout.toString("utf8")}\n${stderr.toString("utf8")}`;
    } catch {
      signal.throwIfAborted();
      throw sourceFailure("version_mismatch", "Cannot read external tool version", false);
    }
    const found = new RegExp(tool.detect.version_pattern, "u").exec(versionOut);
    if (!found) throw sourceFailure("version_mismatch", "Unexpected external tool version output", false);
    version = found[0];
  }
  return { binary: realBinary, env: childEnv, version };
}

/** A declared read-only command, its input closed and no deadline of its own: only the caller's signal stops it. */
async function runSessionCommand(binary: string, argv: readonly string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<SessionCommandResult> {
  signal.throwIfAborted();
  try {
    const { exit_code, stdout, stderr } = await runProgram({ program: binary, argv, cwd, env, output_limit: COMMAND_MAX_BUFFER_BYTES, signal });
    return { stdout: stdout.toString("utf8"), stderr: stderr.toString("utf8"), exit_code };
  } catch (error) {
    signal.throwIfAborted();
    throw error instanceof ProgramStopped
      ? sourceFailure("read_error", "External tool output exceeds limit", false, "workbench.sessions.error.command-output-limit")
      : sourceFailure("read_error", "External tool command failed", true);
  }
}

function cliServiceForBinary(home: string, binary: string): string | null {
  const matches = integrationRegistryFor(home).connectionServices().filter(service => connectorCli(service)?.binary === binary);
  return matches.length === 1 ? matches[0]!.declaration.service_id : null;
}

function createHostConnectionsPort(
  homeDirectory: string,
  homeRoot: string,
  searchPath: () => Promise<string>,
  sourceEnv: NodeJS.ProcessEnv,
): SessionsPorts["connections"] {
  return {
    current(connectionId: string): { enabled: boolean; account_label?: string | null } | null {
      const row = withConnectorConnections(homeDirectory, store => store.get(connectionId), true);
      if (!row) return null;
      const oauthRefused = row.auth_method === "oauth" && refreshRefused(homeDirectory, row);
      return { enabled: Boolean(row.enabled && !row.disconnected_at && !oauthRefused), account_label: row.account_label };
    },
    choices(tool: ExternalToolEntry): { choices: ExternalSessionConnectionChoice[]; connect_service_id: string | null } {
      const route = externalSessionConnectionRoute(tool);
      if (!route) return { choices: [], connect_service_id: null };
      const serviceId = route.via === "service" ? route.service_id : cliServiceForBinary(homeDirectory, route.program);
      if (!serviceId) return { choices: [], connect_service_id: null };
      const rows = withConnectorConnections(
        homeDirectory,
        store => store.list().filter(item => item.service_id === serviceId && (route.via === "cli" ? item.auth_method === "cli" : item.auth_method !== "cli")),
        true,
      ) ?? [];
      const choices: ExternalSessionConnectionChoice[] = rows
        .filter(row => Boolean(row.enabled && !row.disconnected_at && !(row.auth_method === "oauth" && refreshRefused(homeDirectory, row))))
        .map(row => ({
          connection_id: row.connection_id,
          display_name: row.display_name || row.connection_id,
          account_label: row.account_label ?? null,
        }));
      return { choices, connect_service_id: serviceId };
    },
    async request(_connectionId: string, _request: SessionServiceRequest, _signal: AbortSignal): Promise<SessionServiceResponse> {
      throw sourceFailure("read_error", "No direct HTTP session adapter", false);
    },
    async command(connectionId: string, entry: ExternalToolId, argv: readonly string[], signal: AbortSignal): Promise<SessionCommandResult> {
      const tool = externalTool(entry);
      if (!tool) throw sessionsErrors.source_unsupported("Unknown external session tool", { key: "common.error.unavailable" });
      assertReadOnlyToolArgv(tool, argv);

      const connection = withConnectorConnections(homeDirectory, store => store.get(connectionId), true);
      if (!connection) throw sourceFailure("connection_removed", "Selected service connection missing", false);
      if (!connection.enabled || connection.disconnected_at || connection.auth_method !== "cli") {
        throw sourceFailure("login_expired", "Selected CLI connection disabled or disconnected", false);
      }
      const config = withConnectorProtocols(homeDirectory, store => store.get<CliProtocolRecord>(connectionId), true);
      if (!config || config.protocol !== "cli") {
        throw sourceFailure("login_expired", "CLI needs reconnection", false);
      }
      const cliSpec = connectorCli(integrationRegistryFor(homeDirectory).connectionService(connection.service_id));
      if (cliServiceForBinary(homeDirectory, config.binary) !== connection.service_id) {
        throw sourceFailure("read_error", "Cannot determine service for CLI", false);
      }
      if (!cliSpec || cliSpec.binary !== config.binary) {
        throw sourceFailure("login_expired", "Invalid CLI connection configuration", false);
      }

      const call = await cliCall(homeDirectory, connection.service_id);
      const { binary, env } = await resolveVerifiedToolBinary(tool, cliSpec.binary, homeRoot, await searchPath(), sourceEnv, signal);
      const cwd = homeRoot;

      const verifyIdentityFingerprint = async (): Promise<void> => {
        const currentConn = withConnectorConnections(homeDirectory, store => store.get(connectionId), true);
        if (!currentConn) throw sourceFailure("connection_removed", "Connection removed during session read", false);
        if (!currentConn.enabled || currentConn.disconnected_at || currentConn.updated_at !== connection.updated_at
          || withConnectorConnections(homeDirectory, store => store.addressChange(currentConn), "required")) {
          throw sourceFailure("login_expired", "Connection changed during session read", false);
        }
        const { fingerprint } = await readCliIdentity(call, signal, undefined, async args => {
          const result = await runSessionCommand(binary, args, cwd, env, signal);
          if (result.exit_code !== 0) throw sourceFailure("login_expired", "CLI login expired", false);
          return result.stdout;
        }).catch(error => {
          signal.throwIfAborted();
          if (error instanceof ConnectorCliError) throw sourceFailure("parse_error", "Cannot parse CLI login status", false);
          throw error;
        });
        if (!fingerprint || fingerprint !== config.fingerprint) {
          throw sourceFailure("account_changed", "CLI account changed", false);
        }
      };

      await verifyIdentityFingerprint();
      const cmdRes = await runSessionCommand(binary, argv, cwd, env, signal);
      await verifyIdentityFingerprint();
      return cmdRes;
    },
  };
}

/**
 * What the suggestion is asked to look like. It names no count or length: how many items, alternatives and evidence lines, and how long a
 * reason is, are the model's to say and the store's to show (decision 70, D-30). The indexes are bounded by the material it was given.
 */
function buildSuggestionOutputSchema(groupCount: number, projectCount: number) {
  return {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            group: { type: "integer", minimum: 0, maximum: Math.max(0, groupCount - 1) },
            project: {
              anyOf: [
                { type: "integer", minimum: 0, maximum: Math.max(0, projectCount - 1) },
                { type: "null" },
              ],
            },
            alternatives: {
              type: "array",
              items: { type: "integer", minimum: 0, maximum: Math.max(0, projectCount - 1) },
            },
            reason: { type: "string" },
            evidence: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  kind: { type: "string", enum: ["directory", "title", "message"] },
                  text: { type: "string" },
                },
                required: ["kind", "text"],
              },
            },
          },
          required: ["group", "project", "alternatives", "reason", "evidence"],
        },
      },
    },
    required: ["items"],
  } satisfies NonNullable<PrologueStructuredRequest["schema"]>;
}

/**
 * The suggestion as the model gave it, kept although it may not be all it was asked to be (decision 70): each item of an answer that fits
 * the schema is handed on; what an item's fields hold is checked where it is stored (`horizontal/sessions`). An answer that does not fit
 * names no group: it is kept whole as every group's reason, with no project chosen, so the person still reads what the model said and
 * decides. Nothing is dug out of its text (decision Q7).
 */
function keptSuggestionDraft(result: { structured?: unknown; value: string }, groupCount: number): SessionSuggestDraft {
  const value = result.structured;
  const items: unknown[] | undefined = value && typeof value === "object" && Array.isArray((value as { items?: unknown }).items) ? (value as { items: unknown[] }).items : undefined;
  if (items) return { items: items.filter((item): item is SessionSuggestDraftItem => Boolean(item) && typeof item === "object" && !Array.isArray(item)) };
  const reason = result.value.trim();
  return { items: Array.from({ length: groupCount }, (_, group) => ({ group, project: null, alternatives: [], reason, evidence: [] })) };
}

export function createHostSessionsSuggester(
  homeDirectory: string,
  generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory }),
): () => SessionAttributionSuggester | null {
  return () => {
    const generate = generation();
    if (!generate) return null;
    return {
      async suggest(input: SessionSuggestInput, signal: AbortSignal, beforeDispatch?: () => void | Promise<void>): Promise<SessionSuggestDraft> {
        const projectCount = input.project_catalog?.count ?? input.projects.length;
        if (input.groups.length === 0 || projectCount === 0) return { items: [] };
        const outputSchema = buildSuggestionOutputSchema(input.groups.length, projectCount);
        const prompt = materialPrompt(homeDirectory, SESSIONS_SUGGEST, fencedMaterials({ groups: input.groups, projects: input.project_catalog ?? input.projects }, `MATERIALS_${randomUUID()}`));
        // Waits until cancelled by the caller's signal (Decision 88 / D8); the reply is sized by the model's window (D-30).
        const result = await generate(prompt.user, promptRequest(prompt, {
          structured: { name: "session_attribution_suggestions", schema: outputSchema },
          signal, maxOutputTokens: "model-window", beforeDispatch,
          ...(input.text_materials ? { text_materials: input.text_materials } : {}),
        }));
        // A withdrawn model or connection, or the person's cancel, still drops the answer (C-09).
        result.validateResult();
        signal.throwIfAborted();
        return keptSuggestionDraft(result, input.groups.length);
      },
    };
  };
}

// R8 external model-context budget: UTF-16 units of the conversation's newest entries sent in the request; the older ones go with it whole, to be read on demand.
const HANDOFF_INPUT_BUDGET_CHARS = 160_000;
const HANDOFF_SCHEMA = { type: "object", properties: { task: { type: "string" }, items: { type: "array", items: { type: "object", properties: { text: { type: "string" }, ref: { type: "integer", minimum: 0 } }, required: ["text", "ref"] } } }, required: ["task", "items"] } satisfies NonNullable<PrologueStructuredRequest["schema"]>;

function createHostSessionHandoffPort(homeDirectory: string, generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory })): SessionHandoffPort {
  const generate = generation();
  return {
    prepare: generate ? async (entries, signal, beforeDispatch) => {
      const rows = entries.map((entry, ref) => ({ ref, who: entry.who, text: entry.text }));
      let from = rows.length;
      for (let size = 0; from > 0 && (size += JSON.stringify(rows[from - 1]).length) <= HANDOFF_INPUT_BUDGET_CHARS;) from--;
      if (Buffer.byteLength(JSON.stringify(rows.slice(0, from))) > RUN_MATERIAL_BYTES.batch) throw sessionsErrors.material_too_large("The conversation is too long to read in one go", { key: "common.error.too-large" });
      const older = handoffMaterials(rows.slice(0, from)), recent = rows.slice(from);
      const prompt = materialPrompt(homeDirectory, SESSIONS_HANDOFF, fencedMaterials({ entries: recent, ...(older.length ? { older_entries: older.map(one => one.material_id) } : {}) }, `MATERIALS_${randomUUID()}`));
      const result = await generate(prompt.user, promptRequest(prompt, {
        structured: { name: "session_handoff", schema: HANDOFF_SCHEMA }, signal, maxOutputTokens: "model-window", beforeDispatch,
        ...(older.length ? { text_materials: older } : {}),
      }));
      result.validateResult();
      signal.throwIfAborted();
      const value = result.structured as { task?: unknown; items?: unknown } | undefined;
      // An answer that does not fit is no draft: the person writes the line themself, and nothing is dug out of its text.
      return { task: typeof value?.task === "string" ? value.task.trim() : "",
        items: (Array.isArray(value?.items) ? value.items as unknown[] : []).flatMap(item => item && typeof item === "object" && typeof (item as { text?: unknown }).text === "string" && Number.isInteger((item as { ref?: unknown }).ref)
          ? [{ text: (item as { text: string }).text, entry: (item as { ref: number }).ref }] : []) };
    } : null,
    // Outside the Home, in a folder only this person can open: the receiving tool is theirs and reads it like any file of theirs.
    async writeConversation(handoffId, pages) {
      const folder = await handoffFolder(handoffId), file = path.join(folder, `${handoffId}.md`);
      // Never a folder that is there already: it could be someone else's.
      await fs.mkdir(folder, { mode: 0o700 });
      try {
        const handle = await fs.open(file, "wx", 0o400);
        try { for await (const page of pages) await handle.appendFile(`${page}\n`); } finally { await handle.close(); }
      } catch (error) { await fs.rm(folder, { recursive: true, force: true }); throw error; }
      return file;
    },
    discardConversation: async handoffId => fs.rm(await handoffFolder(handoffId), { recursive: true, force: true }),
  };
}

const handoffFolder = async (handoffId: string) => path.join(await fs.realpath(os.tmpdir()), `molis-handoff-${handoffId}`);

/** Whole entries in as few materials as fit, oldest first. */
function handoffMaterials(rows: readonly { ref: number; text: string }[]): AgentOnDemandTextMaterial[] {
  const texts: string[] = [];
  let open = "";
  for (const row of rows) {
    const line = `${JSON.stringify(row)}\n`;
    if (open && Buffer.byteLength(open) + Buffer.byteLength(line) > RUN_MATERIAL_BYTES.item) { texts.push(open); open = ""; }
    open += line;
  }
  if (open) texts.push(open);
  return texts.map((text, index) => ({ material_id: `material:${randomUUID()}`, title: `Older entries ${index + 1}/${texts.length} (JSON lines)`, text, delivery: "on-demand" }));
}

export function createHostSessionsPorts(
  homeDirectory: string,
  catalogRunner: () => LocalWebCatalogRunner | undefined,
  onSearchChanged: () => void,
  options: HostSessionsOptions = {},
): SessionsPorts {
  const homeRoot = path.resolve(options.homeRoot ?? os.homedir());
  const sourceEnv = options.env ?? process.env;
  // The Host's search path for the clients it starts (`hostSearchPath`), unless the caller handed in the environment it stands for.
  const searchPath = async (): Promise<string> => {
    if (options.commandPath !== undefined) return options.commandPath;
    if (options.env) return sourceEnv.PATH ?? "";
    return hostSearchPath(sourceEnv.PATH ?? "");
  };

  const defaultPorts: SessionsPorts = {
    files: createSessionFilesPort(homeRoot, sourceEnv),
    commands: {
      async run(entry: ExternalToolId, argv: readonly string[], signal: AbortSignal): Promise<SessionCommandResult> {
        const tool = externalTool(entry);
        if (!tool) throw sessionsErrors.source_unsupported("Unknown external session tool", { key: "common.error.unavailable" });
        assertReadOnlyToolArgv(tool, argv);
        const { binary, env } = await resolveVerifiedToolBinary(tool, undefined, homeRoot, await searchPath(), sourceEnv, signal);
        return runSessionCommand(binary, argv, homeRoot, env, signal);
      },
      async version(entry: ExternalToolId, signal: AbortSignal): Promise<string> {
        const tool = externalTool(entry);
        if (!tool) throw sessionsErrors.source_unsupported("Unknown external session tool", { key: "common.error.unavailable" });
        return (await resolveVerifiedToolBinary(tool, undefined, homeRoot, await searchPath(), sourceEnv, signal)).version;
      },
    },
    protocols: createCodexProtocolsPort({
      homeRoot,
      sourceEnv,
      productVersion: PRODUCT_VERSION,
      resolveBinary: async (tool, envWithRoot, signal) =>
        resolveVerifiedToolBinary(tool, undefined, homeRoot, await searchPath(), envWithRoot, signal),
    }),
    control: createSessionControlPort({
      homeRoot,
      sourceEnv,
      productVersion: PRODUCT_VERSION,
      resolveBinary: async (tool, signal) => resolveVerifiedToolBinary(tool, undefined, homeRoot, await searchPath(), sourceEnv, signal),
    }),
    connections: createHostConnectionsPort(homeDirectory, homeRoot, searchPath, sourceEnv),
    projects: {
      async read<T>(operation: (snapshot: SessionProjectSnapshot) => T): Promise<T> {
        const runner = catalogRunner();
        if (!runner) return operation({ directories: [], projects: [], bindings: [] });
        return runner({ homeDirectory }, catalog =>
          operation({
            directories: catalog.listWorkspaceDirectory(),
            // The person's projects only: filing a session into the personal space comes with its interface (batch 111).
            projects: catalog.listProjects().map(project => ({ project_id: project.project_id, display_name: project.display_name })),
            bindings: catalog.listRuntimeContextBindings(),
          }),
        );
      },
    },
    directories: {
      identify(dirPath: string): SessionDirectoryIdentity | null {
        return identifySessionDirectory(dirPath, {
          homeDir: homeRoot,
          ...(options.onGitFileRead ? { onFileRead: options.onGitFileRead } : {}),
        });
      },
      identifyAsync(dirPath: string): Promise<SessionDirectoryIdentity | null> {
        return identifySessionDirectoryAsync(dirPath, {
          homeDir: homeRoot,
          ...(options.onGitFileRead ? { onFileRead: options.onGitFileRead } : {}),
        });
      },
    },
    suggester: createHostSessionsSuggester(homeDirectory, options.textGeneration),
    handoff: () => createHostSessionHandoffPort(homeDirectory, options.textGeneration),
    searchChanged: onSearchChanged,
    permissions: {
      listGrantsSync: query => homePermissionServiceFor(homeDirectory).listGrantsSync(query),
      applySync: (caller, ops) => homePermissionServiceFor(homeDirectory).applySync(caller, ops),
      onRevoked: listener => onHomePermissionRevoked(homeDirectory, listener),
    },
    ...(options.clock ? { clock: options.clock } : {}),
  };

  return {
    ...defaultPorts,
    ...options.ports,
  };
}
