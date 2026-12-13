import { SYSTEM_TOOL_NAMES, type PolicyRule } from "@prologue/sdk";
import { MOLIS_ACTION_TOOL_PREFIX } from "./prologue-action-tools.js";
import { SUGGEST_TOOL_PREFIX } from "../gateway-prompts.js";
import { AGENT_TOOLS, SURFACE_TOOLS } from "../tool-catalog.js";

/** Runtime tools the Host lets run without asking each time, as marked in `AGENT_TOOLS`. */
const UNASKED: ReadonlySet<string> = new Set(AGENT_TOOLS.flatMap(tool => tool.unasked && tool.runtime_name ? [tool.runtime_name] : []));

/** Scoped progress/read metadata runs automatically; external side effects still ask per policy. */
export const agentExecutionRules: readonly PolicyRule[] = [
  ...SYSTEM_TOOL_NAMES.filter(name => !UNASKED.has(name) && !(SURFACE_TOOLS as readonly string[]).includes(name))
    .map(name => ({ source: "runtime" as const, effect: "ask" as const, match: { what: "tool" as const, name } })),
  { source: "runtime", effect: "ask", match: { what: "tool", namePrefix: "mcp:" } },
  { source: "runtime", effect: "ask", match: { what: "tool", namePrefix: MOLIS_ACTION_TOOL_PREFIX } },
  // A round's suggestion to the person records a button and runs nothing; clicking it is the person's confirmation (D27).
  { source: "runtime", effect: "allow", match: { what: "tool", namePrefix: SUGGEST_TOOL_PREFIX } },
  ...(["path", "command", "network"] as const).map(what => ({ source: "runtime" as const, effect: "ask" as const, match: { what } })),
  { source: "runtime", effect: "ask", match: { what: "other", labelPrefix: "" } },
];
