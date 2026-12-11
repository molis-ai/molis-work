import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pageCursor } from "@molis-ai/molis-work-plugin-sdk";

export interface LocationLike {
  readonly uri?: unknown;
  readonly targetUri?: unknown;
  readonly range?: { readonly start?: { readonly line?: unknown; readonly character?: unknown } };
  readonly targetRange?: { readonly start?: { readonly line?: unknown; readonly character?: unknown } };
  readonly targetSelectionRange?: { readonly start?: { readonly line?: unknown; readonly character?: unknown } };
}

export interface SymbolPageInput { readonly cursor?: unknown; readonly page_size?: unknown }

/** Re-query the server for a continuation. If its answer changed, an old position must not silently skip entries. */
function pageOf<T>(rows: readonly T[], root: string, query: string[], input: SymbolPageInput) {
  const size = input.page_size ?? 50;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) throw new Error("page_size must be a positive integer");
  if (input.cursor !== undefined && typeof input.cursor !== "string") throw new Error("cursor must be a string");
  const revision = createHash("sha256").update(JSON.stringify(rows)).digest("base64url");
  const cursor = pageCursor(["integer"], root, ["code-intelligence.symbols", ...query, revision]);
  const start = cursor.decode(input.cursor)?.[0] ?? 0;
  const end = Math.min(rows.length, start + size);
  return { rows: rows.slice(start, end), remaining: rows.length - end, next_cursor: end < rows.length ? cursor.encode(end) : null };
}

export function symbolPage(symbols: readonly unknown[], root: string, file: string, input: SymbolPageInput): string {
  const names = symbols.flatMap(symbol => {
    const one = symbol as { readonly name?: unknown; readonly range?: LocationLike["range"] } | null;
    if (typeof one?.name !== "string") return [];
    const line = one.range?.start?.line;
    return [typeof line === "number" ? `${one.name}:${line + 1}` : one.name];
  });
  const { rows, remaining, next_cursor } = pageOf(names, root, [file], input);
  return JSON.stringify({ remaining, next_cursor, text: [`top-level symbols in ${file}`, ...rows].join("\n") });
}

export async function locationPage(definitions: readonly LocationLike[] | LocationLike | null, references: readonly LocationLike[] | null,
  root: string, file: string, symbol: string, input: SymbolPageInput): Promise<string> {
  const defs: readonly LocationLike[] = Array.isArray(definitions) ? definitions : definitions ? [definitions as LocationLike] : [];
  const entries = [...defs.map(location => ({ kind: "definition", location })), ...(references ?? []).map(location => ({ kind: "references", location }))];
  const { rows, remaining, next_cursor } = pageOf(entries, root, [file, symbol], input);
  const lines = await Promise.all(rows.map(async row => `${row.kind}: ${await describeLocation(row.location, root)}`));
  const heading = entries.length ? `symbol ${symbol} in ${file}` : `no definition or references for "${symbol}" in ${file}`;
  return JSON.stringify({ remaining, next_cursor, text: [heading, ...lines].join("\n") });
}

async function describeLocation(one: LocationLike, realRoot: string): Promise<string> {
  const uri = typeof one.uri === "string" ? one.uri : typeof one.targetUri === "string" ? one.targetUri : "";
  const range = one.range ?? one.targetSelectionRange ?? one.targetRange;
  const line = typeof range?.start?.line === "number" ? range.start.line + 1 : undefined;
  const character = typeof range?.start?.character === "number" ? range.start.character + 1 : undefined;
  const suffix = line === undefined ? "" : `:${line}${character === undefined ? "" : `:${character}`}`;
  if (!uri.startsWith("file://")) return `${uri || "(nowhere)"}${suffix}`;
  let decoded: string;
  try { decoded = fileURLToPath(uri); } catch {
    try { decoded = decodeURIComponent(uri.slice("file://".length)); } catch { decoded = uri.slice("file://".length); }
  }
  if (!decoded || !path.isAbsolute(decoded)) return `${decoded || "(nowhere)"}${suffix}`;
  const resolved = await realpath(decoded).catch(() => path.resolve(decoded));
  const rel = path.relative(realRoot, resolved);
  if (rel && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel)) {
    return `${rel.split(path.sep).join("/")}${suffix}`;
  }
  return `${path.basename(decoded) || "(outside)"}${suffix} (outside this round's directory)`;
}
