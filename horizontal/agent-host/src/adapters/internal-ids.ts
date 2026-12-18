import { DELEGATION_TOOLS, DELIVERY_TOOLS, GATEWAY_TOOLS, MEMORY_TOOLS } from "../gateway-prompts.js";
import { AGENT_TOOLS, SURFACE_TOOLS } from "../tool-catalog.js";

// Every tool a round acting through actions can be given, from the same constants that register them: a new tool is covered by itself.
// The runtime's tools are the conversation, sub-task and plan-step ones of the tool catalog and the interface tools; a file or
// command tool's short name (list, read, write) is an ordinary word and is not guarded.
const GUARDED_ORIGINS: ReadonlySet<string> = new Set(["conversation", "subagent", "plan-step"]);
export const GUARDED_TOOL_NAMES: readonly string[] = [...Object.values(GATEWAY_TOOLS), ...Object.values(DELEGATION_TOOLS), ...Object.values(DELIVERY_TOOLS), ...Object.values(MEMORY_TOOLS),
  ...AGENT_TOOLS.filter(entry => GUARDED_ORIGINS.has(entry.origin)).map(entry => entry.runtime_name ?? entry.name), ...SURFACE_TOOLS];

/**
 * Identifiers the Host itself handed the model, shown to the person in a reply: a tool's name, a capability or provider
 * id the round found, a field's own name, an object's id or an error code from a tool's result. Only those count, each
 * as the Host gave it (the person chose this on 2026-10-16): no pattern guesses what looks like an identifier, so a file name, a path
 * or an address the person uses is never one. One that cannot be an ordinary word (a separator in it, four characters
 * or more) is matched; one the person wrote in their own message is theirs.
 */
const SPOKEN_TOOLS = GUARDED_TOOL_NAMES.filter(name => name.includes("-"));
const ADDRESS_RE = /(?:https?:\/\/|\/(?!\/))[\w][^\s<>`"\u3000-\u303f\uff00-\uffef)\]]*/g;
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const idBoundaryPattern = (id: string, flags = "") => new RegExp(`(?<![\\w./@#:-])${escape(id)}(?![\\w/@-]|\\.\\w)`, flags);
const candidateIds = (given: Iterable<string>, theirs: string) => [...new Set([...SPOKEN_TOOLS, ...given])]
  .filter(id => id.length >= 4 && /[._:-]/.test(id) && !theirs.includes(id))
  .sort((a, b) => b.length - a.length);

export function mentionsInternalIds(text: string, given: Iterable<string>, theirs = ""): string[] {
  // Addresses are usable destinations, not spoken identifiers. Preserve their labels for the normal check.
  const stripped = text.replace(ADDRESS_RE, "");
  const found = new Set<string>();
  for (const id of candidateIds(given, theirs)) {
    if (idBoundaryPattern(id).test(stripped)) found.add(id);
  }
  return [...found];
}

/**
 * Sanitizes leaked internal identifiers inline (`D-61` / `D18`) without denying or rewriting the turn.
 * Preserves URLs/paths and identifiers written by the user themselves.
 */
export function sanitizeInternalIds(text: string, given: Iterable<string>, theirs = ""): { text: string; redacted: string[] } {
  const candidates = candidateIds(given, theirs);
  if (!candidates.length || !text) return { text, redacted: [] };
  const redacted = new Set<string>();
  const sanitizeSegment = (segment: string) => {
    let out = segment;
    for (const id of candidates) {
      out = out.replace(idBoundaryPattern(id, "g"), () => {
        redacted.add(id);
        return "[redacted]";
      });
    }
    return out;
  };
  let result = "";
  let last = 0;
  for (const match of text.matchAll(ADDRESS_RE)) {
    const start = match.index ?? 0;
    result += sanitizeSegment(text.slice(last, start)) + match[0];
    last = start + match[0].length;
  }
  result += sanitizeSegment(text.slice(last));
  return { text: result, redacted: [...redacted] };
}

/** Adds what one tool result of a round named to the model: its error code, field names and object ids (never titles). */
export function noteResultIds(ids: Set<string>, event: { type: string; [key: string]: unknown }): void {
  if (event.type !== "tool-result") return;
  if (typeof event.errorCode === "string") ids.add(event.errorCode);
  if (typeof event.text === "string") collectIds(event.text, ids);
}

/** Field names, object ids and error codes in a tool's JSON result: things the Host named, never words of the person. */
function collectIds(text: string, into: Set<string>): void {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return; /* a plain-text result names no fields */ }
  const walk = (node: unknown, key: string | undefined, depth: number) => {
    if (depth > 12 || into.size > 2000) return;
    if (Array.isArray(node)) { for (const item of node) walk(item, key, depth + 1); return; }
    if (node && typeof node === "object") {
      for (const [name, child] of Object.entries(node)) { if (name.includes("_")) into.add(name); walk(child, name, depth + 1); }
      return;
    }
    if (typeof node !== "string" || node.length < 4 || node.length > 200 || !key) return;
    if ((key === "id" || /_id$|Id$/.test(key)) && /[-_.:\d]/.test(node)) into.add(node);
    if ((key === "code" || key === "error_code") && /^[a-z]+(?:\.[a-z_]+)+$/.test(node)) into.add(node);
  };
  walk(value, undefined, 0);
}
