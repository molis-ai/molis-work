import path from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { RUNTIME_DISPLAY_NAMES, SUPPORTED_RUNTIME_IDS, type SupportedRuntimeId } from "@molis-ai/molis-work-contracts/platform/app-host";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { canonicalJsonText, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText, externalToolPath } from "@molis-ai/molis-work-host-base";
import { digest, installerErrors } from "./errors.js";
import type { ConfigInspection, DesiredConnection, RuntimeAdapter } from "./runtime-integration-contract.js";

// ── TOML & JSONC comment-preserving text helpers ─────────────────────────────

function invalidToml(): never {
  throw installerErrors["installer.config_invalid"]("Invalid or ambiguous Molis Work TOML table", { key: "workbench.installer.error.config-invalid" });
}

function tomlKeyPath(source: string): string[] {
  const key = /[A-Za-z0-9_-]+|"(?:[^"\\\x00-\x08\x0a-\x1f\x7f]|\\(?:["\\btnfr]|u[\da-fA-F]{4}|U[\da-fA-F]{8}))*"|'[^'\x00-\x08\x0a-\x1f\x7f]*'/y;
  const parts: string[] = [];
  let at = 0;
  for (;;) {
    while (/[ \t]/.test(source[at] ?? "")) at++;
    key.lastIndex = at;
    const token = key.exec(source)?.[0];
    if (token === undefined) invalidToml();
    if (token[0] === '"') {
      const decoded = token.replace(/\\(u[\da-fA-F]{4}|U[\da-fA-F]{8}|.)/g, (escape: string, value: string) => {
        if (!/^[uU]/.test(value)) return escape;
        const point = parseInt(value.slice(1), 16);
        if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) invalidToml();
        return JSON.stringify(String.fromCodePoint(point)).slice(1, -1);
      });
      parts.push(JSON.parse(decoded.replace(/\t/g, "\\t")) as string);
    } else parts.push(token[0] === "'" ? token.slice(1, -1) : token);
    at += token.length;
    while (/[ \t]/.test(source[at] ?? "")) at++;
    if (at === source.length) return parts;
    if (source[at++] !== ".") invalidToml();
  }
}

function keyBoundary(line: string, wanted: string, from = 0): number {
  let quote = "";
  for (let at = from; at < line.length; at++) {
    const char = line[at]!;
    if (quote) { if (quote === '"' && char === "\\") at++; else if (char === quote) quote = ""; }
    else if (char === '"' || char === "'") quote = char;
    else if (char === wanted) return at;
    else if (char === "#") break;
  }
  return -1;
}

function tomlHeaders(contents: string, family: readonly string[]) {
  // `end` is the end of the table's last key: blank lines and comments after it belong to what follows.
  const headers: Array<{ start: number; end: number; path: string[]; array: boolean }> = [];
  const belongs = (keys: readonly string[]) => family.every((part, at) => keys[at] === part);
  let quote = "", depth = 0, offset = 0, table: string[] = [];
  for (const line of contents.split(/(?<=\n)/)) {
    if (!quote && !depth && /^[ \t]*\[/.test(line)) {
      const opening = line.indexOf("["), array = line[opening + 1] === "[", from = opening + (array ? 2 : 1);
      const end = keyBoundary(line, "]", from), after = end + (array ? 2 : 1);
      if (end < 0 || (array && line[end + 1] !== "]") || !/^[ \t]*(?:#.*)?\r?\n?$/.test(line.slice(after))) invalidToml();
      table = tomlKeyPath(line.slice(from, end));
      headers.push({ start: offset, end: offset + line.length, path: table, array });
      offset += line.length; continue;
    }
    const last = headers.at(-1);
    if (last && (quote || depth || !/^[ \t\r]*(?:#.*)?\n?$/.test(line))) last.end = offset + line.length;
    if (!quote && !depth) {
      const end = keyBoundary(line, "=");
      const keys = end < 0 ? [] : [...table, ...tomlKeyPath(line.slice(0, end))];
      if (end >= 0 && (belongs(keys) || keys.every((part, at) => family[at] === part)) && !belongs(table)) {
        throw installerErrors["installer.config_invalid"]("Molis Work MCP already configured with inline or dotted keys", { key: "workbench.installer.error.config-duplicate" });
      }
    }
    for (let at = 0; at < line.length; at++) {
      const char = line[at]!;
      if (quote) {
        if (quote[0] === '"' && char === "\\") { at++; continue; }
        if (line.startsWith(quote, at)) {
          if (quote.length === 3) while (line[at + quote.length] === char) at++;
          at += quote.length - 1; quote = "";
        }
      } else if (char === "#") break;
      else if (char === '"' || char === "'") { quote = line.startsWith(char.repeat(3), at) ? char.repeat(3) : char; at += quote.length - 1; }
      else if (char === "[" || char === "{") depth++;
      else if (char === "]" || char === "}") { if (--depth < 0) invalidToml(); }
    }
    if (quote.length === 1) invalidToml();
    offset += line.length;
  }
  if (quote || depth) invalidToml();
  return headers;
}

export function extractTomlFamily(contents: string, familyName: string): { text: string; ranges: Array<[number, number]> } | null {
  const family = tomlKeyPath(familyName), matches = tomlHeaders(contents, family);
  const ranges: Array<[number, number]> = [];
  const seen = new Set<string>();
  const ours = (entry: (typeof matches)[number] | undefined) => entry !== undefined && family.every((part, at) => entry.path[at] === part);
  for (let index = 0; index < matches.length; index += 1) {
    const entry = matches[index]!;
    if (!ours(entry)) continue;
    const name = JSON.stringify(entry.path);
    if (entry.array || seen.has(name)) invalidToml();
    seen.add(name);
    ranges.push([entry.start, ours(matches[index + 1]) ? matches[index + 1]!.start : entry.end]);
  }
  if (ranges.length === 0) return null;
  return { text: ranges.map(([start, end]) => contents.slice(start, end)).join("\n"), ranges };
}

export function replaceTomlFamily(contents: string, familyName: string, replacement: string | null): string {
  const family = extractTomlFamily(contents, familyName);
  let next = contents;
  let insertionIndex = contents.length;
  if (family) {
    insertionIndex = family.ranges[0]![0];
    for (const [start, end] of [...family.ranges].reverse()) next = next.slice(0, start) + next.slice(end);
  }
  if (replacement == null) return next;
  const before = next.slice(0, insertionIndex), after = next.slice(insertionIndex);
  return `${before}${before && !before.endsWith("\n") ? "\n" : ""}${replacement.trim()}\n${after}`;
}

type TopLevelJsonLocation =
  | { readonly kind: "replace"; readonly start: number; readonly end: number; readonly keyStart: number; readonly previousComma: number }
  | { readonly kind: "insert"; readonly openBrace: number; readonly closingBrace: number; readonly lastValueEnd: number; readonly hasTrailingComma: boolean };

export function replaceTopLevelJsonProperty(
  original: string | null,
  root: Record<string, unknown>,
  key: string,
  value: unknown,
  options: { readonly jsonc?: boolean } = {},
): string {
  if (original == null) return `${JSON.stringify({ ...root, [key]: value }, null, 2)}\n`;
  const location = findTopLevelJsonProperty(original, key, options.jsonc ?? true);
  if (location?.kind === "replace") return original.slice(0, location.start) + JSON.stringify(value) + original.slice(location.end);
  if (location?.kind === "insert") return insertTopLevelJsonProperty(original, location, key, value);
  throw installerErrors["installer.config_invalid"]("Cannot safely edit this JSON object", { key: "workbench.installer.error.config-invalid" });
}

function insertTopLevelJsonProperty(
  original: string,
  location: Extract<TopLevelJsonLocation, { readonly kind: "insert" }>,
  key: string,
  value: unknown,
): string {
  const entry = `${JSON.stringify(key)}: ${JSON.stringify(value)}`;
  const newline = original.includes("\r\n") ? "\r\n" : "\n";
  const indent = " ".repeat(detectJsonIndent(original));
  if (location.lastValueEnd < 0) {
    const inside = original.slice(location.openBrace + 1, location.closingBrace);
    if (inside.includes("\n")) {
      const lastNewline = inside.lastIndexOf("\n");
      return `${original.slice(0, location.openBrace + 1)}${inside.slice(0, lastNewline + 1)}${indent}${entry}${newline}${inside.slice(lastNewline + 1)}${original.slice(location.closingBrace)}`;
    }
    const pad = inside.trim() ? " " : "";
    return `${original.slice(0, location.closingBrace)}${pad}${entry}${pad}${original.slice(location.closingBrace)}`;
  }
  const between = original.slice(location.lastValueEnd, location.closingBrace);
  const comma = location.hasTrailingComma ? "" : ",";
  if (between.includes("\n")) {
    const lastNewline = between.lastIndexOf("\n");
    return `${original.slice(0, location.lastValueEnd)}${comma}${between.slice(0, lastNewline + 1)}${indent}${entry}${newline}${between.slice(lastNewline + 1)}${original.slice(location.closingBrace)}`;
  }
  return `${original.slice(0, location.lastValueEnd)}${comma}${between} ${entry}${original.slice(location.closingBrace)}`;
}

/** Edit a single MCP registration. Siblings, including their comments, stay byte-for-byte as written. */
export function editJsoncEntry(original: string | null, root: Record<string, unknown>, group: string, key: string, value?: unknown): string {
  const at = original && findTopLevelJsonProperty(original, group, true);
  if (!original || !at || at.kind !== "replace" || original[at.start] !== "{") {
    return value === undefined ? original ?? "" : replaceTopLevelJsonProperty(original, root, group, { [key]: value });
  }
  const content = original.slice(at.start, at.end);
  let edited: string;
  if (value !== undefined) edited = replaceTopLevelJsonProperty(content, objectOrEmpty(root[group]), key, value);
  else {
    const item = findTopLevelJsonProperty(content, key, true);
    if (item?.kind !== "replace") return original;
    const next = skipTrivia(content, item.end, true);
    const head = content.slice(0, item.keyStart), tail = content.slice(item.end);
    if (content[next] === ",") edited = head + content.slice(item.end, next) + content.slice(next + 1);
    else if (item.previousComma >= 0) edited = head.slice(0, item.previousComma) + head.slice(item.previousComma + 1) + tail;
    else edited = head + tail;
  }
  return original.slice(0, at.start) + edited + original.slice(at.end);
}

function findTopLevelJsonProperty(contents: string, requestedKey: string, allowComments: boolean): TopLevelJsonLocation | null {
  let index = skipTrivia(contents, 0, allowComments);
  if (contents[index] !== "{") return null;
  const openBrace = index;
  index += 1;
  let lastValueEnd = -1, hasTrailingComma = false, previousComma = -1;
  let found: TopLevelJsonLocation | undefined;
  while (index < contents.length) {
    index = skipTrivia(contents, index, allowComments);
    if (contents[index] === "}") return found ?? { kind: "insert", openBrace, closingBrace: index, lastValueEnd, hasTrailingComma };
    if (contents[index] !== '"') return null;
    const keyStart = index;
    const keyEnd = scanJsonString(contents, index);
    const key = JSON.parse(contents.slice(index, keyEnd)) as string;
    index = skipTrivia(contents, keyEnd, allowComments);
    if (contents[index] !== ":") return null;
    const valueStart = skipTrivia(contents, index + 1, allowComments);
    if (valueStart >= contents.length) return null;
    const valueEnd = scanJsonValue(contents, valueStart, allowComments);
    if (key === requestedKey) {
      if (found) throw installerErrors["installer.config_invalid"]("Duplicate MCP configuration key", { key: "workbench.installer.error.config-invalid" });
      found = { kind: "replace", start: valueStart, end: valueEnd, keyStart, previousComma };
    }
    lastValueEnd = valueEnd;
    hasTrailingComma = false;
    index = skipTrivia(contents, valueEnd, allowComments);
    if (contents[index] === ",") { hasTrailingComma = true; previousComma = index; index += 1; continue; }
    if (contents[index] === "}") return found ?? { kind: "insert", openBrace, closingBrace: index, lastValueEnd, hasTrailingComma };
    return null;
  }
  return null;
}

function scanJsonString(contents: string, start: number): number {
  let escaped = false;
  for (let index = start + 1; index < contents.length; index += 1) {
    const character = contents[index];
    if (escaped) { escaped = false; continue; }
    if (character === "\\") { escaped = true; continue; }
    if (character === '"') return index + 1;
  }
  throw installerErrors["installer.config_invalid"]("Unterminated JSON string in runtime configuration", { key: "workbench.installer.error.config-invalid" });
}

function scanJsonValue(contents: string, start: number, allowComments: boolean): number {
  const first = contents[start];
  if (first === '"') return scanJsonString(contents, start);
  if (first === "{" || first === "[") {
    const stack = [first];
    let inString = false, escaped = false;
    for (let index = start + 1; index < contents.length; index += 1) {
      const character = contents[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (allowComments && character === "/" && contents[index + 1] === "/") {
        index += 2;
        while (index < contents.length && contents[index] !== "\n") index += 1;
        continue;
      }
      if (allowComments && character === "/" && contents[index + 1] === "*") {
        index += 2;
        while (index < contents.length && !(contents[index] === "*" && contents[index + 1] === "/")) index += 1;
        if (index >= contents.length) throw installerErrors["installer.config_invalid"]("Unterminated JSON value in runtime configuration", { key: "workbench.installer.error.config-invalid" });
        index += 1;
        continue;
      }
      if (character === '"') inString = true;
      else if (character === "{" || character === "[") stack.push(character);
      else if (character === "}" || character === "]") { stack.pop(); if (stack.length === 0) return index + 1; }
    }
    throw installerErrors["installer.config_invalid"]("Unterminated JSON value in runtime configuration", { key: "workbench.installer.error.config-invalid" });
  }
  let index = start;
  while (index < contents.length && !/[\s,}\]]/.test(contents[index]!)
    && !(allowComments && contents[index] === "/" && (contents[index + 1] === "/" || contents[index + 1] === "*"))) index += 1;
  return index;
}

export function parseJsonObject(contents: string, label: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(contents) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch {
    throw installerErrors["installer.config_invalid"](`Invalid ${label} configuration object`, { key: "workbench.installer.error.tool-config-invalid", args: { tool: label } });
  }
}

export function parseJsoncObject(contents: string, label: string): Record<string, unknown> {
  try { return parseJsonObject(contents, label); }
  catch (error) {
    if (!(error instanceof ActionError && ["installer.unsupported", "installer.installation_invalid", "installer.config_invalid", "installer.plan_invalid", "installer.receipt_invalid"].includes(error.code))) throw error;
    return parseJsonObject(stripJsonc(contents), label);
  }
}

function stripJsonc(contents: string): string {
  let result = "", index = 0, inString = false, escaped = false;
  while (index < contents.length) {
    const character = contents[index];
    if (inString) {
      result += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      index += 1; continue;
    }
    if (character === '"') { inString = true; result += character; index += 1; continue; }
    if (character === "/" && contents[index + 1] === "/") {
      index += 2;
      while (index < contents.length && contents[index] !== "\n") index += 1;
      continue;
    }
    if (character === "/" && contents[index + 1] === "*") {
      index += 2;
      while (index < contents.length && !(contents[index] === "*" && contents[index + 1] === "/")) index += 1;
      index = Math.min(index + 2, contents.length);
      continue;
    }
    result += character;
    index += 1;
  }
  return result;
}

export function objectOrEmpty(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function canonicalJson(value: unknown): string {
  return canonicalJsonText(value, "literal")!;
}

function detectJsonIndent(contents: string): number {
  const match = contents.match(/\n( +)"/);
  return match ? Math.min(match[1]!.length, 8) : 2;
}

function skipTrivia(contents: string, start: number, allowComments: boolean): number {
  let index = start;
  while (index < contents.length) {
    if (/\s/.test(contents[index]!)) { index += 1; continue; }
    if (allowComments && contents[index] === "/" && contents[index + 1] === "/") {
      index += 2;
      while (index < contents.length && contents[index] !== "\n") index += 1;
      continue;
    }
    if (allowComments && contents[index] === "/" && contents[index + 1] === "*") {
      index += 2;
      while (index < contents.length && !(contents[index] === "*" && contents[index + 1] === "/")) index += 1;
      index = Math.min(index + 2, contents.length);
      continue;
    }
    break;
  }
  return index;
}

export function tomlString(value: string): string {
  return JSON.stringify(value);
}

export function normalizeBlock(value: string): string {
  return value.trim().replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n");
}

export { digest };

// ── External runtime configuration adapters ──────────────────────────────────

function desiredConnectionFor(runtimeId: SupportedRuntimeId): RuntimeAdapter["desiredConnection"] {
  return (artifacts, molisWorkHome) => ({ runtimeId, launcherPath: artifacts.launcherPath, molisWorkHome });
}

function runtimeEnv(desired: DesiredConnection): Record<string, string> {
  return {
    MOLIS_WORK_HOME: desired.molisWorkHome,
    MOLIS_WORK_MCP_AUDIENCE: "runtime",
    MOLIS_WORK_RUNTIME_ID: desired.runtimeId,
  };
}

function restartInstructionsFor(displayName: string): readonly string[] {
  return [
    readWorkbenchText("workbench.installer.restart.new-session", undefined, textArgs({ tool: displayName })),
    readWorkbenchText("workbench.installer.restart.continue-prompt"),
  ];
}

function inspectSummary(state: "absent" | "current" | "outdated" | "conflict"): string {
  return readWorkbenchText(state === "absent" ? "workbench.installer.config.absent"
    : state === "current" ? "workbench.installer.config.current"
      : state === "outdated" ? "workbench.installer.config.outdated"
        : "workbench.installer.config.conflict");
}

function desiredTomlFamily(desired: DesiredConnection): string {
  return [
    "[mcp_servers.molis-work]",
    `command = ${tomlString(desired.launcherPath)}`,
    "",
    "[mcp_servers.molis-work.env]",
    `MOLIS_WORK_HOME = ${tomlString(desired.molisWorkHome)}`,
    `MOLIS_WORK_MCP_AUDIENCE = ${tomlString("runtime")}`,
    `MOLIS_WORK_RUNTIME_ID = ${tomlString(desired.runtimeId)}`,
  ].join("\n");
}

function inspectTomlConfig(contents: string | null, desired: DesiredConnection): ConfigInspection {
  if (contents == null) return { state: "absent", summary: inspectSummary("absent"), entryFingerprint: null };
  const family = extractTomlFamily(contents, "mcp_servers.molis-work");
  if (!family) return { state: "absent", summary: inspectSummary("absent"), entryFingerprint: null };
  const expected = desiredTomlFamily(desired);
  if (normalizeBlock(family.text) === normalizeBlock(expected)) {
    return { state: "current", summary: inspectSummary("current"), entryFingerprint: digest(normalizeBlock(expected)) };
  }
  const familyBody = family.text.replace(/^\s*\[[^\]\r\n]+\]\s*(?:#.*)?$/gm, "");
  if (/MOLIS_WORK_|(?:command|args)\s*=.*molis-work/i.test(familyBody)) {
    return { state: "outdated", summary: inspectSummary("outdated"), entryFingerprint: digest(normalizeBlock(family.text)) };
  }
  return { state: "conflict", summary: inspectSummary("conflict"), entryFingerprint: digest(normalizeBlock(family.text)) };
}

function connectTomlConfig(contents: string | null, desired: DesiredConnection): string {
  return replaceTomlFamily(contents ?? "", "mcp_servers.molis-work", desiredTomlFamily(desired));
}

function removeTomlConfig(contents: string | null): string | null {
  return contents == null ? null : replaceTomlFamily(contents, "mcp_servers.molis-work", null);
}

function inspectJsonConfig(
  contents: string | null,
  label: string,
  sectionKey: string,
  expected: Record<string, unknown>,
  parse: (raw: string, tool: string) => Record<string, unknown>,
): ConfigInspection {
  if (contents == null) return { state: "absent", summary: inspectSummary("absent"), entryFingerprint: null };
  const section = parse(contents, label)[sectionKey];
  if (section !== undefined && !isRecord(section)) {
    throw installerErrors["installer.config_invalid"]("Expected an object for the MCP server list", { key: "workbench.installer.error.config-invalid" });
  }
  // JSON.parse selects the last duplicate. Require a unique location before offering to edit the source text.
  const group = findTopLevelJsonProperty(contents, sectionKey, true);
  if (!group || (group.kind === "replace" && !findTopLevelJsonProperty(contents.slice(group.start, group.end), "molis-work", true))) {
    throw installerErrors["installer.config_invalid"]("Ambiguous MCP configuration", { key: "workbench.installer.error.config-invalid" });
  }
  const entry = section?.["molis-work"];
  if (entry === undefined) return { state: "absent", summary: inspectSummary("absent"), entryFingerprint: null };
  const actualCanonical = canonicalJson(entry);
  const expectedCanonical = canonicalJson(expected);
  if (actualCanonical === expectedCanonical) {
    return { state: "current", summary: inspectSummary("current"), entryFingerprint: digest(expectedCanonical) };
  }
  if (/molis-work|MOLIS_WORK_/i.test(actualCanonical)) {
    return { state: "outdated", summary: inspectSummary("outdated"), entryFingerprint: digest(actualCanonical) };
  }
  return { state: "conflict", summary: inspectSummary("conflict"), entryFingerprint: digest(actualCanonical) };
}

function connectJsonMcpServers(contents: string | null, label: string, entry: Record<string, unknown>): string {
  const root = contents == null ? {} : parseJsonObject(contents, label);
  return editJsoncEntry(contents, root, "mcpServers", "molis-work", entry);
}

function removeJsonMcpServers(contents: string | null, label: string): string | null {
  if (contents == null) return null;
  return editJsoncEntry(contents, parseJsonObject(contents, label), "mcpServers", "molis-work");
}

const desiredClaudeEntry = (desired: DesiredConnection): Record<string, unknown> => ({
  type: "stdio", command: desired.launcherPath, args: [], env: runtimeEnv(desired),
});

const desiredOpenCodeEntry = (desired: DesiredConnection): Record<string, unknown> => ({
  type: "local", command: [desired.launcherPath], enabled: true, environment: runtimeEnv(desired),
});

const desiredPiEntry = (desired: DesiredConnection): Record<string, unknown> => ({
  command: desired.launcherPath, args: [], env: runtimeEnv(desired), lifecycle: "eager",
});

const toolConfigRoot = (id: "codex" | "opencode", userHome: string, env: NodeJS.ProcessEnv): string =>
  externalToolPath(externalTool(id).character_import.config_root, userHome, env);

const RUNTIME_ADAPTER_BUILDERS: Record<SupportedRuntimeId, (userHome: string, env: NodeJS.ProcessEnv) => RuntimeAdapter> = {
  codex: (userHome, env) => {
    const codexRoot = toolConfigRoot("codex", userHome, env);
    return {
      id: "codex", displayName: RUNTIME_DISPLAY_NAMES.codex, executableNames: ["codex"],
      detectionPaths: [codexRoot], configPath: path.join(codexRoot, "config.toml"),
      desiredConnection: desiredConnectionFor("codex"),
      inspectConfig: inspectTomlConfig, connectConfig: connectTomlConfig, removeConfig: removeTomlConfig,
      get restartInstructions() { return restartInstructionsFor(RUNTIME_DISPLAY_NAMES.codex); },
    };
  },
  "claude-code": (userHome) => ({
    id: "claude-code", displayName: RUNTIME_DISPLAY_NAMES["claude-code"], executableNames: ["claude"],
    detectionPaths: [path.join(userHome, ".claude"), path.join(userHome, ".claude.json")],
    configPath: path.join(userHome, ".claude.json"),
    desiredConnection: desiredConnectionFor("claude-code"),
    inspectConfig: (contents, desired) => inspectJsonConfig(contents, RUNTIME_DISPLAY_NAMES["claude-code"], "mcpServers", desiredClaudeEntry(desired), parseJsonObject),
    connectConfig: (contents, desired) => connectJsonMcpServers(contents, RUNTIME_DISPLAY_NAMES["claude-code"], desiredClaudeEntry(desired)),
    removeConfig: contents => removeJsonMcpServers(contents, RUNTIME_DISPLAY_NAMES["claude-code"]),
    get restartInstructions() { return restartInstructionsFor(RUNTIME_DISPLAY_NAMES["claude-code"]); },
  }),
  opencode: (userHome, env) => {
    const openCodeRoot = toolConfigRoot("opencode", userHome, env);
    return {
      id: "opencode", displayName: RUNTIME_DISPLAY_NAMES.opencode, executableNames: ["opencode"],
      detectionPaths: [openCodeRoot, path.join(userHome, ".opencode")],
      configPath: path.join(openCodeRoot, "opencode.json"),
      desiredConnection: desiredConnectionFor("opencode"),
      inspectConfig: (contents, desired) => inspectJsonConfig(contents, RUNTIME_DISPLAY_NAMES.opencode, "mcp", desiredOpenCodeEntry(desired), parseJsoncObject),
      connectConfig: (contents, desired) => {
        const parsed = contents == null ? { $schema: "https://opencode.ai/config.json" } : parseJsoncObject(contents, RUNTIME_DISPLAY_NAMES.opencode);
        return editJsoncEntry(contents, parsed, "mcp", "molis-work", desiredOpenCodeEntry(desired));
      },
      removeConfig: contents => contents == null ? null : editJsoncEntry(contents, parseJsoncObject(contents, RUNTIME_DISPLAY_NAMES.opencode), "mcp", "molis-work"),
      get restartInstructions() { return restartInstructionsFor(RUNTIME_DISPLAY_NAMES.opencode); },
    };
  },
  "pi-agent": (userHome) => ({
    id: "pi-agent", displayName: RUNTIME_DISPLAY_NAMES["pi-agent"], executableNames: ["pi"],
    detectionPaths: [path.join(userHome, ".pi"), path.join(userHome, ".pi", "agent")],
    configPath: path.join(userHome, ".pi", "agent", "mcp.json"),
    desiredConnection: desiredConnectionFor("pi-agent"),
    inspectConfig: (contents, desired) => inspectJsonConfig(contents, RUNTIME_DISPLAY_NAMES["pi-agent"], "mcpServers", desiredPiEntry(desired), parseJsonObject),
    connectConfig: (contents, desired) => connectJsonMcpServers(contents, RUNTIME_DISPLAY_NAMES["pi-agent"], desiredPiEntry(desired)),
    removeConfig: contents => removeJsonMcpServers(contents, RUNTIME_DISPLAY_NAMES["pi-agent"]),
    get restartInstructions() {
      return [...restartInstructionsFor(RUNTIME_DISPLAY_NAMES["pi-agent"]), readWorkbenchText("workbench.installer.restart.pi-adapter-note")];
    },
  }),
  "grok-build": (userHome) => ({
    id: "grok-build", displayName: RUNTIME_DISPLAY_NAMES["grok-build"], executableNames: ["grok"],
    detectionPaths: [path.join(userHome, ".grok")], configPath: path.join(userHome, ".grok", "config.toml"),
    desiredConnection: desiredConnectionFor("grok-build"),
    inspectConfig: inspectTomlConfig, connectConfig: connectTomlConfig, removeConfig: removeTomlConfig,
    get restartInstructions() { return restartInstructionsFor(RUNTIME_DISPLAY_NAMES["grok-build"]); },
  }),
};

export function runtimeAdapters(userHome: string, env: NodeJS.ProcessEnv): readonly RuntimeAdapter[] {
  return SUPPORTED_RUNTIME_IDS.map(id => RUNTIME_ADAPTER_BUILDERS[id](userHome, env));
}

export function adapterFor(adapters: readonly RuntimeAdapter[], runtimeId: SupportedRuntimeId): RuntimeAdapter {
  const adapter = adapters.find((candidate) => candidate.id === runtimeId);
  if (!adapter) throw installerErrors["installer.unsupported"](`Unsupported runtime ${runtimeId}`, { key: "workbench.installer.error.tool-unsupported", args: { tool: runtimeId } });
  return adapter;
}
