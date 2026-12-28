import { platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import { DELEGATION_TOOLS, DELIVERY_TOOLS, GATEWAY_TOOLS, MEMORY_TOOLS, SUGGEST_TOOL_PREFIX } from "../gateway-prompts.js";
import { AGENT_TOOLS, SURFACE_TOOLS } from "../tool-catalog.js";
import type { ToolFailureRecords } from "./prologue-stream-helpers.js";

// Every tool a round acting through actions can be given, from the same constants that register them: a new tool is covered by itself.
// The runtime's tools are the conversation, sub-task and plan-step ones of the tool catalog and the interface tools; a file or
// command tool's short name (list, read, write) is an ordinary word and is not guarded.
const GUARDED_ORIGINS: ReadonlySet<string> = new Set(["conversation", "subagent", "plan-step"]);
export const GUARDED_TOOL_NAMES: readonly string[] = [...Object.values(GATEWAY_TOOLS), ...Object.values(DELEGATION_TOOLS), ...Object.values(DELIVERY_TOOLS), ...Object.values(MEMORY_TOOLS),
  ...AGENT_TOOLS.filter(entry => GUARDED_ORIGINS.has(entry.origin)).map(entry => entry.runtime_name ?? entry.name), ...SURFACE_TOOLS];

/**
 * Identifiers the Host itself issued, shown to the person in a reply: a guarded tool's name, a capability or provider id the
 * round was given, a platform error code, or the id of a work, memory or suggestion one of the Host's own tools answered with.
 * Only those count, each as the Host gave it (the person chose this on 2026-10-16): no pattern guesses what looks like an
 * identifier, and what a capability, a service or a file answers with (its field names, its records' numbers) is the person's data.
 * One that cannot be an ordinary word (a separator in it, four characters or more) is matched; one the person wrote in their
 * own message is theirs.
 */
const SPOKEN_TOOLS = GUARDED_TOOL_NAMES.filter(name => name.includes("-"));
/**
 * What is copied or opened as it stands: a fenced block (one still being written included), inline code, an address or a path.
 */
const KEPT_RE = new RegExp([
  /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?<fence>`{3,}|~{3,})[^\n`]*(?:\n(?![ \t>]*\k<fence>)[^\n]*)*(?:\n[ \t>]*\k<fence>[`~]*)?/,
  /(?<!`)(?<ticks>`+)(?!`)(?:(?!\n[ \t]*\n)[^])*?(?<!`)\k<ticks>(?!`)/,
  /(?:https?:\/\/|\/(?!\/))[\w][^\s<>`"\u3000-\u303f\uff00-\uffef)\]]*/,
].map(part => part.source).join("|"), "gm");
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const idBoundaryPattern = (id: string, flags = "") => new RegExp(`(?<![\\w./@#:-])${escape(id)}(?![\\w/@-]|\\.\\w)`, flags);
const candidateIds = (given: Iterable<string>, theirs: string) => [...new Set([...SPOKEN_TOOLS, ...given])]
  .filter(id => id.length >= 4 && /[._:-]/.test(id) && !theirs.includes(id))
  .sort((a, b) => b.length - a.length);

/**
 * Sanitizes leaked internal identifiers inline (`D-61` / `D18`) without denying or rewriting the turn.
 * Preserves code, URLs/paths and identifiers written by the user themselves.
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
  for (const match of text.matchAll(KEPT_RE)) {
    const start = match.index ?? 0;
    result += sanitizeSegment(text.slice(last, start)) + match[0];
    last = start + match[0].length;
  }
  result += sanitizeSegment(text.slice(last));
  return { text: result, redacted: [...redacted] };
}

/** The tools whose call names a capability by its exact identity. */
const IDENTITY_CALLS: ReadonlySet<string> = new Set([GATEWAY_TOOLS.read, GATEWAY_TOOLS.change, GATEWAY_TOOLS.direct, GATEWAY_TOOLS.suggest]);
type Fields = Record<string, unknown>;

/** Adds what one tool result of a round issued to the model: the runtime's error code, and the ids one of the Host's own tools answered with. */
export function noteResultIds(ids: Set<string>, event: { type: string; [key: string]: unknown }): void {
  if (event.type !== "tool-result") return;
  if (typeof event.errorCode === "string") ids.add(event.errorCode);
  if (typeof event.name === "string" && typeof event.text === "string") for (const id of issuedBy(event.name, event.text)) if (typeof id === "string") ids.add(id);
}

/** A refusal the Host recorded on a call names a platform code; a provider's own reason is not the Host's. */
export function noteRefusalCode(ids: Set<string>, code: string | undefined): void {
  if (code && platformErrorKind(code)) ids.add(code);
}

/**
 * The identifiers a saved round was given, from its own record: what its tools issued, the refusals the Host recorded, and each
 * capability a call named, except one refused because no such capability was offered (the model's own invention).
 */
export function savedRunIds(events: Iterable<{ type: string; [key: string]: unknown }>, refusals: ToolFailureRecords = {}): Set<string> {
  const ids = new Set<string>();
  for (const { code } of Object.values(refusals)) noteRefusalCode(ids, code);
  for (const event of events) {
    noteResultIds(ids, event);
    if (event.type !== "tool-call") continue;
    const { id, name, input } = event.call as { id: string; name: string; input?: Fields };
    const code = Object.hasOwn(refusals, id) ? refusals[id]!.code : undefined;
    if (!IDENTITY_CALLS.has(name) || code === "actions.missing" || code === "actions.reference_invalid") continue;
    for (const value of [input?.capability_id, input?.provider_id]) if (typeof value === "string") ids.add(value);
  }
  return ids;
}

/** The ids in the answer of one of the Host's own tools, read where that tool writes them. Any other tool's answer is not the Host's. */
function issuedBy(tool: string, text: string): unknown[] {
  const suggest = tool === GATEWAY_TOOLS.suggest || tool.startsWith(SUGGEST_TOOL_PREFIX);
  const own = suggest || tool === GATEWAY_TOOLS.find || (Object.values(DELEGATION_TOOLS) as string[]).includes(tool) || (Object.values(MEMORY_TOOLS) as string[]).includes(tool);
  if (!own) return [];
  let answer: Fields;
  try { answer = (JSON.parse(text) ?? {}) as Fields; } catch { return []; /* a refusal in words issues no ids */ }
  const rows = (value: unknown) => (Array.isArray(value) ? value : [value]).filter((row): row is Fields => Boolean(row) && typeof row === "object");
  if (tool === GATEWAY_TOOLS.find) return rows(answer.capabilities).flatMap(row => [row.capability_id, row.provider_id, row.plugin_uuid]);
  if (suggest) return [answer.offered];
  return [answer, ...rows(answer.memories), ...rows(answer.items), ...rows(answer.delegated), ...rows(answer.work), ...rows(answer.works)].flatMap(row => [row.memory_id, row.work_id]);
}
