import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantTokenUsage } from "./assistant-usage-ledger.js";
import { workPartition } from "./assistant-service-shared.js";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { AGENT_TOOLS } from "@molis-ai/molis-work-service-agent-host";
import { MODEL_FAILURE_TEXT_KEYS } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { AgentRecoveryReport, AgentRunView, AgentStopCategory, AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import { failedStep } from "./activity-failure.js";
import type { AssistantActivity, AssistantRecovery, AssistantWorkState, AssistantWorkObject, AssistantRoundDiagnostics } from "@molis-ai/molis-work-contracts/services/assistant";
import type { StoredRound, StoredWork } from "./assistant-store.js";
import { desktopVerb } from "./desktop-activity.js";
import { readWorkbenchText } from "../ui-error-words.js";
import { format } from "@molis-ai/molis-work-plugin-sdk/ui";

/** How a work's state, rounds and activity read to the person and on the diagnostics page: pure functions, no Host. */
export function stateOf(phase: AgentRunView["phase"] | null | undefined, recovery: boolean): AssistantWorkState {
  if (recovery) return "needs-check";
  switch (phase) {
    case undefined: case null: return "idle";
    case "starting": case "running": case "compacting": return "running";
    case "awaiting-input": return "waiting-input";
    case "awaiting-review": return "waiting-review";
    case "paused": return "paused";
    case "completed": return "completed";
    case "failed": return "failed";
    case "cancelled": case "stopped": return "stopped";
    case "reconcile-required": return "needs-check";
  }
}

/** Titles of the capabilities a scope offered at its latest round start, to name them in the activity. */
export type CapabilityTitles = Map<string, { title: string; provider: string }>;

/**
 * After the runtime compacts a long work, earlier replies reach the model labelled “[retained assistant …]” or
 * “[historical … run:…]”, and it sometimes opens its answer with them. They are the runtime's bookkeeping, not
 * something said to the person: labels at the very start of a reply are dropped, and a reply that was only labels goes.
 * 兜底（决定 90）：SDK 的历史整理标签只有文本；这里只清理显示副本，不从标签推断状态或权限。
 */
const RUNTIME_LABELS = /^(?:[^\S\n]*\[(?:retained|historical) [^\]\n]*\][^\S\n]*\n?)+/;
export function spokenTurns<T extends { kind: string; text: string }>(turns: readonly T[]): T[] {
  return turns.flatMap(turn => {
    if (turn.kind !== "assistant" || !RUNTIME_LABELS.test(turn.text)) return [turn];
    const text = turn.text.replace(RUNTIME_LABELS, "");
    return text.trim() ? [{ ...turn, text }] : [];
  });
}

/** One round for the developer diagnostics page: its run's frozen start, what it was given, and where it stopped. */
export function roundDiagnostics(work: StoredWork, round: StoredRound, view: AgentRunView | null): AssistantRoundDiagnostics {
  const frozen = view?.frozen;
  return {
    work_id: work.work_id, work_title: work.title, project_id: workPartition(work), session_id: work.session_id,
    run_id: round.run_id, started_at: round.started_at, ended_at: view?.ended_at ?? null, phase: view?.phase ?? "unknown", stop_reason: view?.stop_reason ?? null, ...(view?.stop_reason_code ? { stop_reason_code: view.stop_reason_code } : {}),
    frozen: frozen ? { model_id: frozen.model_id, role: { id: frozen.role_id }, execution: frozen.execution,
      character: frozen.character ? { ref: frozen.character.ref, title: frozen.character.title } : null,
      prompts: frozen.prompts.map(({ prompt_id, hash, layer, user_revision }) => ({ prompt_id, hash, layer, ...(user_revision !== undefined ? { user_revision } : {}) })),
      ...(frozen.history ? { history: frozen.history } : {}), ...(frozen.thinking ? { thinking: frozen.thinking } : {}) } : null,
    materials: round.materials.map(material => ({ kind: material.kind,
      title: round.opening?.kind === "reask" && material.draft ? tryUiText("common.question.reask-draft") ?? material.title : material.title, explicit: material.explicit, ...(material.draft ? { draft: true } : {}),
      ...(material.object ? { object: { ...material.object } } : {}),
      ...(material.capability ? { capability: { capability_id: material.capability.capability_id, provider_id: material.capability.provider_id } } : {}),
      ...(material.method ? { method: { ...material.method } } : {}) })),
    usage: view?.usage ? assistantTokenUsage(view.usage) : null,
    failures: (view?.activity ?? []).filter(item => item.state === "failed" || item.state === "unknown")
      .map(item => ({ tool: item.name, target: cutHead(item.target, 200), state: item.state as "failed" | "unknown", summary: item.name !== "subagent" ? cutHead(item.summary, 400)
        : readWorkbenchText(item.state === "unknown" ? "workbench.assistant-process.child.unknown"
          : item.error_code === "CANCELLED" ? "workbench.assistant-process.child.cancelled" : "workbench.assistant-process.child.failed"), ...(item.output ? { detail: cutHead(item.output, 600) } : {}) })),
  };
}

/** The title a change's output gives the object it made or changed (`{ id, title }` at the top or one level down). */
export function titleIn(output: unknown, id: string): string | null {
  const named = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) && (value as { id?: unknown }).id === id
    && typeof (value as { title?: unknown }).title === "string" && (value as { title: string }).title.trim() ? (value as { title: string }).title.trim() : null;
  if (named(output)) return named(output);
  if (output && typeof output === "object") for (const value of Object.values(output as Record<string, unknown>)) { const found = named(value); if (found) return found; }
  return null;
}

export function describeObjects(objects: readonly AssistantWorkObject[]): string {
  return JSON.stringify(objects.map(({ relation, title, subject, state, recorded_revision, current_revision, moved_to }) => ({
    relation, title, kind: subject.kind, id: subject.id, state, recorded_revision, current_revision, moved_to,
  })));
}

const SIMPLE_STOP_KEYS = {
  "memory-permission": "workbench.assistant-stop.memory-permission",
  "model-idle": "workbench.assistant-stop.model-idle",
  "time-limit": "workbench.assistant-stop.time-limit",
  budget: "workbench.assistant-stop.turn-budget",
  interrupted: "workbench.assistant-stop.interrupted",
  "compaction-failed": "workbench.assistant-stop.compaction-failed",
  "compaction-cancelled": "workbench.assistant-stop.compaction-cancelled",
  guardrail: "workbench.assistant-stop.guardrail",
  "guardrail-error": "workbench.assistant-stop.guardrail-error",
  cancelled: "workbench.assistant-stop.cancelled",
  stopped: "workbench.assistant-stop.stopped",
  "outcome-unknown": "workbench.assistant-stop.outcome-unknown",
  "path-protected": "workbench.assistant-stop.path-protected",
  "storage-unavailable": "workbench.assistant-stop.storage-unavailable",
  "room-full": "workbench.assistant-stop.room-full",
  "model-error": "workbench.assistant-stop.model-error",
  "question-unreadable": "workbench.assistant-stop.question-unreadable",
  "suggestion-unreadable": "workbench.assistant-stop.suggestion-unreadable",
  "supplement-unavailable": "workbench.assistant-stop.supplement-unavailable",
} as const satisfies Readonly<Record<Exclude<AgentStopCategory, "turn-limit" | "model-failed">, string>>;

/**
 * Why a round stopped, in the person's words, from what the run says about its end: its category and, for a model call the provider
 * failed, the provider's reason, in the same words a single call gets. A limit is a boundary the round kept, not a crash: what it did
 * stays, and the person can let it go on. The run's `stop_reason` is for developers and is never read here.
 */
export function stopInWords(stop: Pick<AgentRunView, "stop_category" | "model_failure">, maxTurns?: number): string {
  const category = stop.stop_category;
  if (category === "turn-limit") {
    if (maxTurns === undefined) return readWorkbenchText("workbench.assistant-stop.turn-budget");
    return readWorkbenchText("workbench.assistant-stop.turn-limit", undefined, [{ name: "count", kind: "number", number: maxTurns, style: "decimal" }]);
  }
  if (category === "model-failed") return readWorkbenchText(stop.model_failure ? MODEL_FAILURE_TEXT_KEYS[stop.model_failure] : "workbench.assistant-stop.model-error");
  return readWorkbenchText(category ? SIMPLE_STOP_KEYS[category] : "common.error.internal");
}

/** A returned Memory tool can mean a pending candidate or no change; only its whole receipt says which, so a cut one is not read. */
function memoryActivityResult(item: AgentToolActivity): Partial<Pick<AssistantActivity, "verb" | "target" | "state" | "detail">> {
  if (item.state !== "completed" || !["remember", "suggest-memory", "forget-memory", "erase-from-memory"].includes(item.name)) return {};
  if (!item.output || item.output_truncated) return { state: "unknown" };
  let result: unknown;
  try { result = JSON.parse(item.output); } catch { return { state: "unknown" }; }
  if (!result || typeof result !== "object" || Array.isArray(result)) return { state: "unknown" };
  if (item.name === "forget-memory") {
    if ("forgotten" in result && result.forgotten === true) return {};
    if ("forgotten" in result && result.forgotten === false) return { state: "failed", detail: readWorkbenchText("workbench.assistant.error.memory-not-disabled") };
    return { state: "unknown" };
  }
  if (item.name === "erase-from-memory") {
    if ("erased" in result && result.erased === true) return {};
    if ("erased" in result && result.erased === false) return { state: "failed", detail: readWorkbenchText("workbench.assistant.error.memory-not-erased") };
    return { state: "unknown" };
  }
  const candidate = "candidate_id" in result && typeof result.candidate_id === "string" && result.candidate_id.length > 0;
  if (item.name === "suggest-memory") return candidate ? { verb: "memory-suggest", target: "" } : { state: "unknown" };
  if (!("scope" in result) || typeof result.scope !== "string" || !["personal", "project", "character"].includes(result.scope)
    || !("applies" in result) || typeof result.applies !== "string" || !("memory_id" in result)) return { state: "unknown" };
  if (result.memory_id === "" && candidate) return { verb: "memory-suggest", target: "" };
  return typeof result.memory_id === "string" && result.memory_id.length > 0 && !candidate ? {} : { state: "unknown" };
}
/**
 * The Agent tools' activity as the person reads it, keyed by a tool's name in the Agent Host's tool set or the runtime's own name for it
 * (`AGENT_TOOLS`; the side panel's browser tools are the runtime's, offered by the surface). Presenting stays here; the names are the set's.
 */
const ACTIVITY_WORDS: Readonly<Record<string, string>> = { "find-capabilities": "lookup", "read-capability": "read", "change-capability": "change", "change-reversible": "change", "ask-user": "ask", "update-todo": "todo",
  "suggest-action": "suggest",
  // A professional Agent's own tools, as the person reads them: on files and commands, never a business capability.
  "read": "file-read", "read-file": "file-read", "list": "file-list", "search": "file-search", "edit": "file-change", "edit-file": "file-change",
  "write": "file-change", "run-command": "command", "command-output": "command-output", "await-commands": "command-output", "find-tools": "lookup-tools",
  // Sub-tasks handed to works of their own.
  "delegate-work": "delegate", "check-delegated-work": "delegate-check", "follow-up-delegated-work": "delegate-follow-up", "stop-delegated-work": "delegate-stop", "report-delivery": "deliver",
  // The person's memory.
  "remember": "memory-keep", "list-memories": "memory-list", "forget-memory": "memory-forget", "erase-from-memory": "memory-erase", "suggest-memory": "memory-suggest",
};
/**
 * The side panel's browser tools: runtime tools the surface offers, not in a role's `host_tools`, so not in the Agent tool set.
 * They are presentation-only here (the runtime names its own calls with them).
 */
const SURFACE_ACTIVITY_WORDS: Readonly<Record<string, string>> = { "surface-list": "browser-list", "surface-observe": "browser-look", "surface-act": "browser-act" };
/**
 * Activity verbs by tool name: the names come from the Agent Host's one tool set (`AGENT_TOOLS`), so a name the Host no longer has
 * never gets a word here, and the runtime's own name for a tool starts from the set's name for it. A tool the set has but nobody wrote
 * a word for falls back to its name; adding one is a display decision, not a second list of tools.
 */
export const TOOL_ACTIVITY_VERBS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(AGENT_TOOLS.flatMap((entry): Array<[string, string]> => {
    const word = ACTIVITY_WORDS[entry.name] ?? (entry.runtime_name ? ACTIVITY_WORDS[entry.runtime_name] : undefined);
    if (!word) return [];
    return entry.runtime_name && entry.runtime_name !== entry.name ? [[entry.name, word], [entry.runtime_name, word]] : [[entry.name, word]];
  })),
  ...SURFACE_ACTIVITY_WORDS,
};
/** What the Host itself did to a round, shown as activity. */
const HOST_ACTIVITY_VERBS: Readonly<Record<string, string>> = {
  // The Host's own activities, by the ids it gives them: it let a round that only announced its next step continue, the
  // runtime condensed a long work's context, and a round ended still only saying what it would do after its one continuation.
  subagent: "child", "auto-continue": "auto-continue", compaction: "compact", "ended-on-promise": "ended-on-promise", approval: "approval",
};
const ACTIVITY_VERBS: Readonly<Record<string, string>> = { ...TOOL_ACTIVITY_VERBS, ...HOST_ACTIVITY_VERBS };
/** Plan-step tools (reading, reporting and progressing the step a round holds), by the tool set's origin, not by name. */
const PLAN_STEP_TOOLS: ReadonlySet<string> = new Set(AGENT_TOOLS.filter(entry => entry.origin === "plan-step").flatMap(entry => [entry.name, entry.runtime_name ?? entry.name]));

/** Activity in the person's terms: what was looked up, read or changed — not the tool log. */
export function presentActivity(activity: readonly AgentToolActivity[], titles: CapabilityTitles | undefined, ended = false): AssistantActivity[] {
  return activity.flatMap(item => {
    if (item.name === "reasoning" || item.name === "context-remaining") return [];
    // Sub-task traffic, messages to other sessions and task-board steps are not the assistant's own steps: the panel gets
    // their words with the subagent / board surface (43-1), not as raw tool names.
    if (item.name === "dispatch-subagent" || item.name === "await-subagents" || item.name === "steer-subagent"
      || item.name === "session-send" || item.name.startsWith("board-") || PLAN_STEP_TOOLS.has(item.name)) return [];
    const verb = desktopVerb(item, ACTIVITY_VERBS[item.name] ?? item.name);
    const isCapability = verb === "read" || verb === "change" || verb === "suggest";
    const named = isCapability ? titles?.get(item.target) : undefined;
    const target = isCapability ? (named ? `${named.provider} · ${named.title}` : "") : item.target;
    // Sent and not finished: it may have happened, so it is neither done nor a failure to retry.
    const uncertain = item.state === "failed" && (item.error_code === "EFFECT_RECONCILE_REQUIRED" || item.error_code === "actions.outcome_unknown");
    const reason = item.state === "failed" && !uncertain ? (item.failure_reason ?? failureReason(item)) : undefined;
    // A round that is over has nothing still going on: a step it never closed is one whose outcome nobody recorded.
    const state = uncertain || (ended && item.state === "started") ? "unknown" as const : item.state;
    const { detail, failure } = failedStep(item);
    const capability = isCapability && item.target ? { capability_id: item.target } : {};
    const answer = verb === "ask" && item.state === "completed" ? answerOf(item.output) : "";
    const code = state === "failed" && item.error_code ? { error_code: item.error_code } : {};
    return [{ call_id: item.call_id, verb, target, state, ...capability, ...(reason ? { reason } : {}), ...(detail ? { detail } : {}), ...(failure ? { failure } : {}), ...code, ...(answer ? { answer } : {}),
      ...memoryActivityResult(item),
      ...(item.sequence !== undefined ? { sequence: item.sequence } : {}) }];
  });
}

/** The codes of a capability switched off for the Assistant, uninstalled or no longer offered by the time it would run (even after approval). */
const WITHDRAWN = new Set(["assistant.action_revoked", "mcp.action_revoked", "actions.unavailable", "HOST_CAPABILITY_MISSING"]);

/** Why a failed step did not happen, from what was recorded with it: how it ended, else its code. Its wording is never read. */
function failureReason(item: AgentToolActivity): AssistantActivity["reason"] {
  // The person answered “拒绝” on its confirmation.
  if (item.ended_by === "person-declined") return "declined";
  // The round ended while it still waited for approval, or the runtime stopped before it ran.
  if (item.ended_by === "round-ended" || item.error_code === "TOOL_INTERRUPTED") return "interrupted";
  if (item.error_code === "EFFECT_NOT_AUTHORIZED") return "not-authorized";
  if (item.error_code && WITHDRAWN.has(item.error_code)) return "unavailable";
  // Anything else, an input refused before anyone was asked among it, is a plain failure the round can correct.
  return undefined;
}

/** What the person answered a question with, from the runtime's receipt: what they wrote, or the options they picked. */
function answerOf(output: string | undefined): string {
  let parsed: { kind?: unknown; value?: unknown; picked?: unknown };
  try { parsed = JSON.parse(output ?? ""); } catch { return ""; }
  if (parsed.kind === "text" && (typeof parsed.value === "string" || typeof parsed.value === "boolean")) return String(parsed.value);
  if (parsed.kind !== "questionnaire" || !Array.isArray(parsed.picked)) return "";
  // A one-turn folder has its own receipt. It is never a lasting answer to carry to a successor.
  if (parsed.picked.length === 1 && parsed.picked[0]?.id === "project-folder") return "";
  return parsed.picked.map(pick => {
    const one = pick as { labels?: unknown; other?: unknown };
    return format.list.text([...(Array.isArray(one.labels) ? one.labels.filter((label): label is string => typeof label === "string") : []), ...(typeof one.other === "string" && one.other ? [one.other] : [])]);
  }).filter(Boolean).join("\n");
}

export function recoveryView(report: AgentRecoveryReport): AssistantRecovery {
  return { blockers: [...report.blockers], rounds: report.runs.filter(run => !run.subagent).map(run => ({ run_id: run.run_id, version: run.version, can_close: run.can_close,
    blockers: [...run.blockers], operations: run.operations.map(operation => ({ summary: operation.summary, outcome: operation.outcome })) })) };
}
