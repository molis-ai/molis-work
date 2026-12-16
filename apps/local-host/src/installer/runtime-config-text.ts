import { installerErrors } from "./errors.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { createHash } from "node:crypto";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";


function invalidToml(): never {
  throw installerErrors["installer.config_invalid"]("Invalid or ambiguous Molis Work TOML table", { key: "workbench.installer.error.config-invalid" });
}

/** TOML keys are semantic segments: quoted dots are part of a key, whitespace around actual dots is not. */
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
        if (point > 0x10ffff || point >= 0xd800 && point <= 0xdfff) invalidToml();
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

/** Scan table boundaries only, preserving value bytes. A header printed inside a string or array is not a table. */
function tomlHeaders(contents: string, family: readonly string[]) {
  const headers: Array<{ start: number; path: string[]; array: boolean }> = [];
  const belongs = (keys: readonly string[]) => family.every((part, at) => keys[at] === part);
  let quote = "", depth = 0, offset = 0, table: string[] = [];
  for (const line of contents.split(/(?<=\n)/)) {
    if (!quote && !depth && /^[ \t]*\[/.test(line)) {
      const opening = line.indexOf("["), array = line[opening + 1] === "[", from = opening + (array ? 2 : 1);
      const end = keyBoundary(line, "]", from), after = end + (array ? 2 : 1);
      if (end < 0 || array && line[end + 1] !== "]" || !/^[ \t]*(?:#.*)?\r?\n?$/.test(line.slice(after))) invalidToml();
      table = tomlKeyPath(line.slice(from, end));
      headers.push({ start: offset, path: table, array });
      offset += line.length; continue;
    }
    if (!quote && !depth) {
      const end = keyBoundary(line, "=");
      const keys = end < 0 ? [] : [...table, ...tomlKeyPath(line.slice(0, end))];
      if (end >= 0 && (belongs(keys) || keys.every((part, at) => family[at] === part)) && !belongs(table)) {
        // An inline/dotted definition cannot safely be rewritten as our separate table family.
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
  for (let index = 0; index < matches.length; index += 1) {
    const entry = matches[index]!;
    if (!family.every((part, at) => entry.path[at] === part)) continue;
    const name = JSON.stringify(entry.path);
    if (entry.array || seen.has(name)) invalidToml();
    seen.add(name);
    ranges.push([entry.start, matches[index + 1]?.start ?? contents.length]);
  }
  if (ranges.length === 0) return null;
  return { text: ranges.map(([start, end]) => contents.slice(start, end)).join("\n"), ranges };
}

export function replaceTomlFamily(contents: string, familyName: string, replacement: string | null): string {
  const family = extractTomlFamily(contents, familyName);
  let next = contents;
  let insertionIndex = contents.length;
  if (family) {
    insertionIndex = family.ranges[0][0];
    for (const [start, end] of [...family.ranges].reverse()) next = next.slice(0, start) + next.slice(end);
  }
  if (replacement == null) return next;
  const before = next.slice(0, insertionIndex), after = next.slice(insertionIndex);
  return `${before}${before && !before.endsWith("\n") ? "\n" : ""}${replacement.trim()}\n${after}`;
}

type TopLevelJsonLocation =
  | { readonly kind: "replace"; readonly start: number; readonly end: number; readonly keyStart: number; readonly previousComma: number }
  | {
    readonly kind: "insert";
    readonly openBrace: number;
    readonly closingBrace: number;
    readonly lastValueEnd: number;
    readonly hasTrailingComma: boolean;
  };

export function replaceTopLevelJsonProperty(
  original: string | null,
  root: Record<string, unknown>,
  key: string,
  value: unknown,
  options: { readonly jsonc?: boolean } = {},
): string {
  if (original == null) return `${JSON.stringify({ ...root, [key]: value }, null, 2)}\n`;
  const allowComments = options.jsonc ?? true;
  const location = findTopLevelJsonProperty(original, key, allowComments);
  if (location?.kind === "replace") {
    return original.slice(0, location.start) + JSON.stringify(value) + original.slice(location.end);
  }
  if (location?.kind === "insert") {
    return insertTopLevelJsonProperty(original, location, key, value);
  }
  return `${JSON.stringify({ ...root, [key]: value }, null, detectJsonIndent(original))}${original.endsWith("\n") ? "\n" : ""}`;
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
      const head = inside.slice(0, lastNewline + 1);
      const tail = inside.slice(lastNewline + 1);
      return `${original.slice(0, location.openBrace + 1)}${head}${indent}${entry}${newline}${tail}${original.slice(location.closingBrace)}`;
    }
    const pad = inside.trim() ? " " : "";
    return `${original.slice(0, location.closingBrace)}${pad}${entry}${pad}${original.slice(location.closingBrace)}`;
  }
  const between = original.slice(location.lastValueEnd, location.closingBrace);
  const comma = location.hasTrailingComma ? "" : ",";
  if (between.includes("\n")) {
    const lastNewline = between.lastIndexOf("\n");
    const head = between.slice(0, lastNewline + 1);
    const tail = between.slice(lastNewline + 1);
    return `${original.slice(0, location.lastValueEnd)}${comma}${head}${indent}${entry}${newline}${tail}${original.slice(location.closingBrace)}`;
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

function findTopLevelJsonProperty(
  contents: string,
  requestedKey: string,
  allowComments: boolean,
): TopLevelJsonLocation | null {
  let index = skipTrivia(contents, 0, allowComments);
  if (contents[index] !== "{") return null;
  const openBrace = index;
  index += 1;
  let lastValueEnd = -1;
  let hasTrailingComma = false;
  let previousComma = -1;
  while (index < contents.length) {
    index = skipTrivia(contents, index, allowComments);
    if (contents[index] === "}") {
      return { kind: "insert", openBrace, closingBrace: index, lastValueEnd, hasTrailingComma };
    }
    if (contents[index] !== '"') return null;
    const keyStart = index;
    const keyEnd = scanJsonString(contents, index);
    const key = JSON.parse(contents.slice(index, keyEnd)) as string;
    index = skipTrivia(contents, keyEnd, allowComments);
    if (contents[index] !== ":") return null;
    const valueStart = skipTrivia(contents, index + 1, allowComments);
    if (valueStart >= contents.length) return null;
    const valueEnd = scanJsonValue(contents, valueStart, allowComments);
    if (key === requestedKey) return { kind: "replace", start: valueStart, end: valueEnd, keyStart, previousComma };
    lastValueEnd = valueEnd;
    hasTrailingComma = false;
    index = skipTrivia(contents, valueEnd, allowComments);
    if (contents[index] === ",") {
      hasTrailingComma = true;
      previousComma = index;
      index += 1;
      continue;
    }
    if (contents[index] === "}") {
      return { kind: "insert", openBrace, closingBrace: index, lastValueEnd, hasTrailingComma };
    }
    return null;
  }
  return null;
}

function scanJsonString(contents: string, start: number): number {
  let escaped = false;
  for (let index = start + 1; index < contents.length; index += 1) {
    const character = contents[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (character === '"') return index + 1;
  }
  throw installerErrors["installer.config_invalid"]("Unterminated JSON string in runtime configuration", { key: "workbench.installer.error.config-invalid" });
}

function scanJsonValue(contents: string, start: number, allowComments: boolean): number {
  const first = contents[start];
  if (first === '"') return scanJsonString(contents, start);
  if (first === "{" || first === "[") {
    const stack = [first];
    let inString = false;
    let escaped = false;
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
      else if (character === "}" || character === "]") {
        stack.pop();
        if (stack.length === 0) return index + 1;
      }
    }
    throw installerErrors["installer.config_invalid"]("Unterminated JSON value in runtime configuration", { key: "workbench.installer.error.config-invalid" });
  }
  let index = start;
  while (
    index < contents.length
    && !/[\s,}\]]/.test(contents[index]!)
    && !(allowComments && contents[index] === "/" && (contents[index + 1] === "/" || contents[index + 1] === "*"))
  ) {
    index += 1;
  }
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
  try {
    return parseJsonObject(contents, label);
  } catch (error) {
    if (!((error instanceof ActionError && ["installer.unsupported","installer.installation_invalid","installer.config_invalid","installer.plan_invalid","installer.receipt_invalid"].includes(error.code)))) throw error;
    return parseJsonObject(stripJsonc(contents), label);
  }
}

function stripJsonc(contents: string): string {
  let result = "";
  let index = 0;
  let inString = false;
  let escaped = false;
  while (index < contents.length) {
    const character = contents[index];
    if (inString) {
      result += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      index += 1;
      continue;
    }
    if (character === '"') {
      inString = true;
      result += character;
      index += 1;
      continue;
    }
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
  return match ? Math.min(match[1].length, 8) : 2;
}

function skipTrivia(contents: string, start: number, allowComments: boolean): number {
  let index = start;
  while (index < contents.length) {
    if (/\s/.test(contents[index]!)) {
      index += 1;
      continue;
    }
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

export function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
