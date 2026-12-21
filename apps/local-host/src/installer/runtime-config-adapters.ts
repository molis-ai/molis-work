import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { installerErrors } from "./errors.js";
import path from "node:path";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { externalToolPath } from "../external-tool-path.js";

import type { RuntimeAdapter, SupportedRuntimeId, DesiredConnection, ConfigInspection } from "./runtime-integration-contract.js";
import { tomlString, extractTomlFamily, normalizeBlock, digest, replaceTomlFamily, parseJsonObject, objectOrEmpty, canonicalJson, editJsoncEntry, replaceTopLevelJsonProperty, parseJsoncObject } from "./runtime-config-text.js";
import { RUNTIME_DISPLAY_NAMES } from "@molis-ai/molis-work-contracts/platform/app-host";

const codexAdapter = (root: string): RuntimeAdapter => ({
  id: "codex",
  displayName: RUNTIME_DISPLAY_NAMES.codex,
  executableNames: ["codex"],
  detectionPaths: [root],
  configPath: path.join(root, "config.toml"),
  desiredConnection: (artifacts, molisWorkHome) => ({
    runtimeId: "codex",
    launcherPath: artifacts.launcherPath,
    molisWorkHome,
  }),
  inspectConfig: inspectCodexConfig,
  connectConfig: connectCodexConfig,
  removeConfig: removeCodexConfig,
  get restartInstructions() { return restartInstructionsFor(RUNTIME_DISPLAY_NAMES.codex); },
});

const claudeCodeAdapter = (userHome: string): RuntimeAdapter => ({
  id: "claude-code",
  displayName: RUNTIME_DISPLAY_NAMES["claude-code"],
  executableNames: ["claude"],
  detectionPaths: [path.join(userHome, ".claude"), path.join(userHome, ".claude.json")],
  configPath: path.join(userHome, ".claude.json"),
  desiredConnection: (artifacts, molisWorkHome) => ({
    runtimeId: "claude-code",
    launcherPath: artifacts.launcherPath,
    molisWorkHome,
  }),
  inspectConfig: inspectClaudeConfig,
  connectConfig: connectClaudeConfig,
  removeConfig: removeClaudeConfig,
  get restartInstructions() { return restartInstructionsFor(RUNTIME_DISPLAY_NAMES["claude-code"]); },
});

const openCodeAdapter = (userHome: string, root: string): RuntimeAdapter => ({
  id: "opencode",
  displayName: RUNTIME_DISPLAY_NAMES.opencode,
  executableNames: ["opencode"],
  detectionPaths: [
    root,
    path.join(userHome, ".opencode"),
  ],
  configPath: path.join(root, "opencode.json"),
  desiredConnection: (artifacts, molisWorkHome) => ({
    runtimeId: "opencode",
    launcherPath: artifacts.launcherPath,
    molisWorkHome,
  }),
  inspectConfig: inspectOpenCodeConfig,
  connectConfig: connectOpenCodeConfig,
  removeConfig: removeOpenCodeConfig,
  get restartInstructions() { return restartInstructionsFor(RUNTIME_DISPLAY_NAMES.opencode); },
});

const piAgentAdapter = (userHome: string): RuntimeAdapter => ({
  id: "pi-agent",
  displayName: RUNTIME_DISPLAY_NAMES["pi-agent"],
  executableNames: ["pi"],
  detectionPaths: [path.join(userHome, ".pi"), path.join(userHome, ".pi", "agent")],
  configPath: path.join(userHome, ".pi", "agent", "mcp.json"),
  desiredConnection: (artifacts, molisWorkHome) => ({
    runtimeId: "pi-agent",
    launcherPath: artifacts.launcherPath,
    molisWorkHome,
  }),
  inspectConfig: inspectPiConfig,
  connectConfig: connectPiConfig,
  removeConfig: removePiConfig,
  get restartInstructions() {
    return [
      ...restartInstructionsFor(RUNTIME_DISPLAY_NAMES["pi-agent"]),
      readWorkbenchText("workbench.installer.restart.pi-adapter-note"),
    ];
  },
});

const grokBuildAdapter = (userHome: string): RuntimeAdapter => ({
  id: "grok-build",
  displayName: RUNTIME_DISPLAY_NAMES["grok-build"],
  executableNames: ["grok"],
  detectionPaths: [path.join(userHome, ".grok")],
  configPath: path.join(userHome, ".grok", "config.toml"),
  desiredConnection: (artifacts, molisWorkHome) => ({
    runtimeId: "grok-build",
    launcherPath: artifacts.launcherPath,
    molisWorkHome,
  }),
  inspectConfig: inspectCodexConfig,
  connectConfig: connectCodexConfig,
  removeConfig: removeCodexConfig,
  get restartInstructions() { return restartInstructionsFor(RUNTIME_DISPLAY_NAMES["grok-build"]); },
});

export function runtimeAdapters(userHome: string, env: NodeJS.ProcessEnv): readonly RuntimeAdapter[] {
  const root = (id: "codex" | "opencode") => externalToolPath(externalTool(id).character_import.config_root, userHome, env);
  return [
    codexAdapter(root("codex")),
    claudeCodeAdapter(userHome),
    openCodeAdapter(userHome, root("opencode")),
    piAgentAdapter(userHome),
    grokBuildAdapter(userHome),
  ];
}

function restartInstructionsFor(displayName: string): readonly string[] {
  return [
    readWorkbenchText("workbench.installer.restart.new-session", undefined, textArgs({ tool: displayName })),
    readWorkbenchText("workbench.installer.restart.continue-prompt"),
  ];
}

export function adapterFor(adapters: readonly RuntimeAdapter[], runtimeId: SupportedRuntimeId): RuntimeAdapter {
  const adapter = adapters.find((candidate) => candidate.id === runtimeId);
  if (!adapter) throw installerErrors["installer.unsupported"](`Unsupported runtime ${runtimeId}`, { key: "workbench.installer.error.tool-unsupported", args: { tool: runtimeId } });
  return adapter;
}

function desiredCodexFamily(desired: DesiredConnection): string {
  return [
    "[mcp_servers.molis-work]",
    `command = ${tomlString(desired.launcherPath)}`,
    "",
    "[mcp_servers.molis-work.env]",
    `MOLIS_WORK_HOME = ${tomlString(desired.molisWorkHome)}`,
    `MOLIS_WORK_MCP_AUDIENCE = ${tomlString("runtime")}`,
    `MOLIS_WORK_RUNTIME_ID = ${tomlString(desired.runtimeId)}`,
    `MOLIS_WORK_CLIENT_AUTH = ${tomlString("independent")}`,
  ].join("\n");
}

function inspectSummary(state: "absent" | "current" | "outdated" | "conflict"): string {
  return readWorkbenchText(state === "absent" ? "workbench.installer.config.absent"
    : state === "current" ? "workbench.installer.config.current"
      : state === "outdated" ? "workbench.installer.config.outdated"
        : "workbench.installer.config.conflict");
}

function inspectCodexConfig(contents: string | null, desired: DesiredConnection): ConfigInspection {
  if (contents == null) return { state: "absent", summary: inspectSummary("absent"), entryFingerprint: null };
  const family = extractTomlFamily(contents, "mcp_servers.molis-work");
  if (!family) {
    return { state: "absent", summary: inspectSummary("absent"), entryFingerprint: null };
  }
  const expected = desiredCodexFamily(desired);
  if (normalizeBlock(family.text) === normalizeBlock(expected)) {
    return { state: "current", summary: inspectSummary("current"), entryFingerprint: digest(normalizeBlock(expected)) };
  }
  const familyBody = family.text.replace(/^\s*\[[^\]\r\n]+\]\s*(?:#.*)?$/gm, "");
  if (/MOLIS_WORK_|(?:command|args)\s*=.*molis-work/i.test(familyBody)) {
    return { state: "outdated", summary: inspectSummary("outdated"), entryFingerprint: digest(normalizeBlock(family.text)) };
  }
  return { state: "conflict", summary: inspectSummary("conflict"), entryFingerprint: digest(normalizeBlock(family.text)) };
}

function connectCodexConfig(contents: string | null, desired: DesiredConnection): string {
  return replaceTomlFamily(contents ?? "", "mcp_servers.molis-work", desiredCodexFamily(desired));
}

function removeCodexConfig(contents: string | null): string | null {
  if (contents == null) return null;
  return replaceTomlFamily(contents, "mcp_servers.molis-work", null);
}

function desiredClaudeEntry(desired: DesiredConnection): Record<string, unknown> {
  return {
    type: "stdio",
    command: desired.launcherPath,
    args: [],
    env: {
      MOLIS_WORK_HOME: desired.molisWorkHome,
      MOLIS_WORK_MCP_AUDIENCE: "runtime",
      MOLIS_WORK_RUNTIME_ID: desired.runtimeId,
      MOLIS_WORK_CLIENT_AUTH: "independent",
    },
  };
}

function inspectClaudeConfig(contents: string | null, desired: DesiredConnection): ConfigInspection {
  if (contents == null) return { state: "absent", summary: inspectSummary("absent"), entryFingerprint: null };
  const root = parseJsonObject(contents, RUNTIME_DISPLAY_NAMES["claude-code"]);
  const servers = objectOrEmpty(root.mcpServers);
  const entry = servers["molis-work"];
  if (entry == null) {
    return { state: "absent", summary: inspectSummary("absent"), entryFingerprint: null };
  }
  const expected = desiredClaudeEntry(desired);
  if (canonicalJson(entry) === canonicalJson(expected)) {
    return { state: "current", summary: inspectSummary("current"), entryFingerprint: digest(canonicalJson(expected)) };
  }
  if (/molis-work|MOLIS_WORK_/i.test(canonicalJson(entry))) {
    return { state: "outdated", summary: inspectSummary("outdated"), entryFingerprint: digest(canonicalJson(entry)) };
  }
  return { state: "conflict", summary: inspectSummary("conflict"), entryFingerprint: digest(canonicalJson(entry)) };
}

function connectClaudeConfig(contents: string | null, desired: DesiredConnection): string {
  const root = contents == null ? {} : parseJsonObject(contents, RUNTIME_DISPLAY_NAMES["claude-code"]);
  const servers: Record<string, unknown> = { ...objectOrEmpty(root.mcpServers), "molis-work": desiredClaudeEntry(desired) };
  return replaceTopLevelJsonProperty(contents, root, "mcpServers", servers);
}

function removeClaudeConfig(contents: string | null): string | null {
  if (contents == null) return null;
  const root = parseJsonObject(contents, RUNTIME_DISPLAY_NAMES["claude-code"]);
  const servers = { ...objectOrEmpty(root.mcpServers) };
  delete servers["molis-work"];
  return replaceTopLevelJsonProperty(contents, root, "mcpServers", servers);
}

function desiredOpenCodeEntry(desired: DesiredConnection): Record<string, unknown> {
  return {
    type: "local",
    command: [desired.launcherPath],
    enabled: true,
    environment: {
      MOLIS_WORK_HOME: desired.molisWorkHome,
      MOLIS_WORK_MCP_AUDIENCE: "runtime",
      MOLIS_WORK_RUNTIME_ID: desired.runtimeId,
      MOLIS_WORK_CLIENT_AUTH: "independent",
    },
  };
}

function inspectOpenCodeConfig(contents: string | null, desired: DesiredConnection): ConfigInspection {
  if (contents == null) return { state: "absent", summary: inspectSummary("absent"), entryFingerprint: null };
  const root = parseJsoncObject(contents, RUNTIME_DISPLAY_NAMES.opencode);
  const mcpServers = objectOrEmpty(root.mcp);
  const entry = mcpServers["molis-work"];
  if (entry == null) {
    return { state: "absent", summary: inspectSummary("absent"), entryFingerprint: null };
  }
  const expected = desiredOpenCodeEntry(desired);
  if (canonicalJson(entry) === canonicalJson(expected)) {
    return { state: "current", summary: inspectSummary("current"), entryFingerprint: digest(canonicalJson(expected)) };
  }
  if (/molis-work|MOLIS_WORK_/i.test(canonicalJson(entry))) {
    return { state: "outdated", summary: inspectSummary("outdated"), entryFingerprint: digest(canonicalJson(entry)) };
  }
  return { state: "conflict", summary: inspectSummary("conflict"), entryFingerprint: digest(canonicalJson(entry)) };
}

function connectOpenCodeConfig(contents: string | null, desired: DesiredConnection): string {
  const root = contents == null
    ? { $schema: "https://opencode.ai/config.json" }
    : parseJsoncObject(contents, RUNTIME_DISPLAY_NAMES.opencode);
  return editJsoncEntry(contents, root, "mcp", "molis-work", desiredOpenCodeEntry(desired));
}

function removeOpenCodeConfig(contents: string | null): string | null {
  if (contents == null) return null;
  const root = parseJsoncObject(contents, RUNTIME_DISPLAY_NAMES.opencode);
  return editJsoncEntry(contents, root, "mcp", "molis-work");
}

function desiredPiEntry(desired: DesiredConnection): Record<string, unknown> {
  return {
    command: desired.launcherPath,
    args: [],
    env: {
      MOLIS_WORK_HOME: desired.molisWorkHome,
      MOLIS_WORK_MCP_AUDIENCE: "runtime",
      MOLIS_WORK_RUNTIME_ID: desired.runtimeId,
      MOLIS_WORK_CLIENT_AUTH: "independent",
    },
    lifecycle: "eager",
  };
}

function inspectPiConfig(contents: string | null, desired: DesiredConnection): ConfigInspection {
  if (contents == null) return { state: "absent", summary: inspectSummary("absent"), entryFingerprint: null };
  const root = parseJsonObject(contents, RUNTIME_DISPLAY_NAMES["pi-agent"]);
  const servers = objectOrEmpty(root.mcpServers);
  const entry = servers["molis-work"];
  if (entry == null) {
    return { state: "absent", summary: inspectSummary("absent"), entryFingerprint: null };
  }
  const expected = desiredPiEntry(desired);
  if (canonicalJson(entry) === canonicalJson(expected)) {
    return { state: "current", summary: inspectSummary("current"), entryFingerprint: digest(canonicalJson(expected)) };
  }
  if (/molis-work|MOLIS_WORK_/i.test(canonicalJson(entry))) {
    return { state: "outdated", summary: inspectSummary("outdated"), entryFingerprint: digest(canonicalJson(entry)) };
  }
  return { state: "conflict", summary: inspectSummary("conflict"), entryFingerprint: digest(canonicalJson(entry)) };
}

function connectPiConfig(contents: string | null, desired: DesiredConnection): string {
  const root = contents == null ? {} : parseJsonObject(contents, RUNTIME_DISPLAY_NAMES["pi-agent"]);
  const servers: Record<string, unknown> = { ...objectOrEmpty(root.mcpServers), "molis-work": desiredPiEntry(desired) };
  return replaceTopLevelJsonProperty(contents, root, "mcpServers", servers);
}

function removePiConfig(contents: string | null): string | null {
  if (contents == null) return null;
  const root = parseJsonObject(contents, RUNTIME_DISPLAY_NAMES["pi-agent"]);
  const servers = { ...objectOrEmpty(root.mcpServers) };
  delete servers["molis-work"];
  return replaceTopLevelJsonProperty(contents, root, "mcpServers", servers);
}

