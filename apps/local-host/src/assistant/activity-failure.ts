import { platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantActivityFailure } from "@molis-ai/molis-work-contracts/services/assistant";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/**
 * What sort of failure a step's refusal was (specs/visual-ui-experience ⑤, user 2026-10-23), from the code recorded with the step
 * (`error_code`), and for an input the capability's contract refused, which fields broke which rule (the kernel writes them as
 * `/path keyword`, never the values). The page says it in the person's words and folds the text itself away. An owner can declare its own
 * kind. Without a declared kind or platform code the text stays unclassified.
 */
export function activityFailure(item: AgentToolActivity): AssistantActivityFailure | undefined {
  const code = item.error_code;
  const kind = item.error_kind ?? (code === "TOOL_ARGUMENTS_INVALID" ? "invalid" : code ? platformErrorKind(code) : undefined);
  if (!kind) return undefined;
  // 纯格式解析（CQ §6，不是词表）：the contract validator's refusal crosses the runtime only as text, each broken field as a JSON
  // pointer then the schema keyword it broke; only that shape is read (paths and keywords, never words), and only for an input refusal.
  const said = `${item.summary} ${item.output ?? ""}`;
  const fields = kind === "invalid" ? [...said.matchAll(/(?:^|[：:,]\s*)(\/(?!\/)[\w./~-]*) ([A-Za-z]+)\b/g)].slice(0, 3).map(([, path, rule]) => ({ path, rule })) : [];
  return { kind, ...(fields.length ? { fields } : {}) };
}

/** A failed step's own text (bounded, the runtime's code prefix dropped) and how it is classified; empty for any other step. */
export function failedStep(item: AgentToolActivity): { detail: string; failure?: AssistantActivityFailure } {
  const detail = item.state === "failed" && item.output ? cutHead(item.output.replace(/\s+/g, " ").trim().replace(/^[A-Z][A-Z_]+:\s*/, ""), 300) : "";
  return { detail, failure: item.state === "failed" ? activityFailure(item) : undefined };
}
