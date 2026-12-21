import { personalInputText } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantTokenUsage } from "./assistant-usage-ledger.js";
import { workPartition, type AssistantServicePorts } from "./assistant-service-shared.js";
import { actionKey, actionReference } from "./assistant-round-actions.js";
import { hostLog } from "../host-log.js";
import { activeLocale } from "../web-locale.js";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { directoryKey, roundMaterialId } from "./assistant-method-materials.js";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { AGENT_TOOLS, ROUND_TEXT_READER } from "@molis-ai/molis-work-service-agent-host";
import { isAgentHostNotice, isAgentPeerNotice, type AgentActivityKind, type AgentRecoveryReport, type AgentRunView, type AgentStopCategory, type AgentToolActivity, type AgentTurnView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MODEL_FAILURE_TEXT_KEYS } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { failedStep } from "./activity-failure.js";
import { PROJECT_FOLDER_QUESTION, assistantMaterialVersion, type AssistantActivity, type AssistantRecovery, type AssistantWorkState, type AssistantWorkObject, type AssistantRoundDiagnostics } from "@molis-ai/molis-work-contracts/services/assistant";
import type { StoredRound, StoredWork } from "./assistant-store.js";
import { desktopVerb } from "./desktop-activity.js";
import { readWorkbenchText } from "../ui-error-words.js";
import { format, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";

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
export type CapabilityTitles = Map<string, { title: string; provider: string; plugin_id?: string }>;
export const activityLocale = (work: StoredWork) => JSON.stringify([workPartition(work), activeLocale()]);

/** Scope display names to this language and exact installation. A plain id is sufficient only if unambiguous. */
export async function activityTitles(ports: AssistantServicePorts, work: StoredWork, views: readonly ActionView[]): Promise<CapabilityTitles> {
  // A broken locale pack must not prevent the work from starting. The
  // owner's declared names remain available when its translation cannot load.
  let labels;
  try { labels = await ports.activityWords?.(work, views); }
  catch (error) { hostLog.warn("assistant", "activity_words_unavailable", error); }
  const titles: CapabilityTitles = new Map(), seen = new Set<string>();
  for (const view of views) {
    const words = { title: labels?.titles.get(view) ?? view.action.title, provider: labels?.providers.get(view) ?? view.provider.title,
      ...(view.provider.plugin_id ? { plugin_id: view.provider.plugin_id } : {}) };
    titles.set(actionKey(actionReference(view)), words);
    if (seen.has(view.capability_id)) titles.delete(view.capability_id);
    else titles.set(view.capability_id, words);
    seen.add(view.capability_id);
  }
  return titles;
}

/** The opening comes from the round's original, never the model task (which
 * can include attachments and private context). Only its place comes from the transcript. */
export function spokenTurns(turns: readonly AgentTurnView[], round: Pick<StoredRound, "opening">, opening: string): AgentTurnView[] {
  const first = turns.findIndex(turn => turn.kind === "user" && !turn.steer);
  return turns.flatMap((turn, index) => {
    if (index === first) return opening ? [{ ...turn, text: opening }] : [];
    if (round.opening?.kind === "subtask-update" && turn.kind === "notice" && turn.self_update && !turn.text) return [];
    // The platform's repeat and reminder notices (62-4B-1f) carry facts this page does not word yet: they are left out. Host notices are worded when drawn.
    if (turn.notice !== undefined && !isAgentPeerNotice(turn.notice) && !isAgentHostNotice(turn.notice)) return [];
    if (turn.steer && (turn.kind === "user" || turn.kind === "notice")) {
      const text = personalInputText(turn.text, turn.steer);
      if (text !== undefined) return [{ ...turn, kind: "user" as const, text }];
    }
    // The HTTP renderer adds localized HTML without mutating the frozen events.
    return [{ ...turn }];
  });
}

/**
 * A compaction step in the viewer's language (decision 97), read from `common.agent.compaction.*` at presentation time
 * so background runs never freeze `"…"` or an earlier locale into the run view.
 */
export function compactionActivityWords(
  item: Pick<AgentToolActivity, "name" | "state" | "compaction">,
  read: (key: string, args?: Record<string, string | number>) => string = (key, args) =>
    readWorkbenchText(key, undefined, args ? textArgs(args) : undefined),
): { target: string; summary: string; output: string } | undefined {
  if (item.name !== "compaction") return undefined;
  const outcome = item.compaction?.outcome
    ?? (item.state === "started" || item.state === "unknown" ? "started" : item.state === "failed" ? "failed" : "updated");
  const replaced = outcome === "updated" ? item.compaction?.replaced : undefined;
  const output = outcome === "started"
    ? read("common.agent.compaction.working")
    : outcome === "updated"
      ? (typeof replaced === "number" && Number.isSafeInteger(replaced)
        ? read("common.agent.compaction.replaced", { count: replaced })
        : read("common.agent.compaction.updated"))
      : outcome === "skipped"
        ? read("common.agent.compaction.skipped")
        : outcome === "cancelled"
          ? read("common.agent.compaction.cancelled")
          : read("common.agent.compaction.failed");
  const summary = outcome === "started" ? read("common.agent.compaction.started") : output;
  return { target: read("common.agent.compaction.target"), summary, output };
}

/** One round for the developer diagnostics page: its run's frozen start, what it was given, and where it stopped. */
export function roundDiagnostics(
  work: Pick<StoredWork, "work_id" | "title" | "session_id" | "scope">,
  round: Pick<StoredRound, "run_id" | "started_at" | "opening" | "materials">,
  view: AgentRunView | null,
): AssistantRoundDiagnostics {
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
      .map(item => {
        const compaction = compactionActivityWords(item);
        const detail = compaction ? compaction.output : item.output;
        return { tool: item.name, target: cutHead(compaction ? compaction.target : item.target, 200), state: item.state as "failed" | "unknown",
          summary: compaction ? cutHead(compaction.summary, 400)
            : item.name !== "subagent" ? cutHead(item.summary, 400)
            : readWorkbenchText(item.state === "unknown" ? "workbench.assistant-process.child.unknown"
              : item.error_code === "CANCELLED" ? "workbench.assistant-process.child.cancelled" : "workbench.assistant-process.child.failed"),
          ...(detail ? { detail: cutHead(detail, 600) } : {}) };
      }),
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
  subagent: "child", compaction: "compact", approval: "approval",
};
const ACTIVITY_VERBS: Readonly<Record<string, string>> = { ...TOOL_ACTIVITY_VERBS, ...HOST_ACTIVITY_VERBS };
/**
 * Sub-task traffic, messages to other sessions, the board and the plan step a round holds: not the assistant's own steps. The panel
 * gets their words with the subagent / board surface (43-1), not as raw tool names.
 */
const NOT_OWN_STEPS: ReadonlySet<AgentActivityKind> = new Set(["subagent", "message", "board", "plan-step"]);
/** A business capability read, changed or offered as a button: named by its provider and title, not by a tool. */
const CAPABILITY_STEPS: ReadonlySet<AgentActivityKind> = new Set(["capability-read", "capability-change", "suggest"]);

function readTarget(id: string | undefined, materials?: StoredRound["materials"]) {
  if (!id) return "";
  const key = directoryKey(id);
  if (key) return readWorkbenchText(key);
  const index = materials?.findIndex(entry => roundMaterialId("material", entry.material_id) === id);
  if (!materials || index === undefined || index < 0) return "";
  const item = materials[index]!;
  if (!materials.some(other => other !== item && other.title === item.title)) return item.title;
  const edition = assistantMaterialVersion(materials, index);
  const label = edition !== undefined
    ? readWorkbenchText("workbench.assistant-source.version", undefined, [{ name:"version", kind:"text", text:edition }])
    : readWorkbenchText("workbench.assistant-source.attachment", undefined, [{ name:"n", kind:"number", number:index + 1, style:"decimal" }]);
  return `${item.title} · ${label}`;
}

/** Activity in the person's terms: what was looked up, read or changed — not the tool log. */
export function presentActivity(activity: readonly AgentToolActivity[], titles: CapabilityTitles | undefined, ended = false, materials?: StoredRound["materials"]): AssistantActivity[] {
  return activity.flatMap(item => {
    if (item.name === "reasoning" || item.name === "context-remaining") return [];
    if (item.activity_kind && NOT_OWN_STEPS.has(item.activity_kind)) return [];
    const source = item.name === ROUND_TEXT_READER;
    const verb = item.skill ? "skill" : source ? "read" : desktopVerb(item, ACTIVITY_VERBS[item.name] ?? item.name);
    const isCapability = !source && !item.skill && item.activity_kind !== undefined && CAPABILITY_STEPS.has(item.activity_kind);
    const named = isCapability ? titles?.get(item.provider_id ? actionKey({ capability_id: item.target, provider_id: item.provider_id }) : item.target) : undefined;
    const compaction = compactionActivityWords(item);
    const target = item.skill ? item.skill.name ?? "" : source ? readTarget(item.read_material_id, materials) : isCapability ? (named ? `${named.provider} · ${named.title}` : "") : compaction ? compaction.target : item.target;
    // Sent and not finished: it may have happened, so it is neither done nor a failure to retry.
    const uncertain = item.state === "failed" && (item.error_code === "EFFECT_RECONCILE_REQUIRED" || item.error_code === "actions.outcome_unknown");
    const reason = item.state === "failed" && !uncertain ? (item.failure_reason ?? failureReason(item)) : undefined;
    // A step without a receipt is unknown when its round ends. Background child
    // receipts arrive independently, joined by attempt in assistantChildActivity.
    const state = uncertain || (ended && item.state === "started") ? "unknown" as const : item.state;
    // invoke-skill can return the inline method body even when the invocation
    // itself failed. Only an actual tool error is a diagnostic in that case.
    const { detail, failure } = item.skill && !item.error_code ? {} : compaction
      ? { detail: item.state === "failed" ? compaction.output : "" }
      : failedStep(item);
    const capability = isCapability && item.target ? { capability_id: item.target } : {};
    // Where it went, for the page showing this conversation: read out of the plugin into it, or out of it into the plugin.
    const plugin = named?.plugin_id && state === "completed" ? { kind: "plugin" as const, plugin_id: named.plugin_id } : undefined, here = { kind: "assistant-composer" as const };
    const hint = plugin && verb === "read" ? { transfer_hint: { from: plugin, to: here } } : plugin && verb === "change" ? { transfer_hint: { from: here, to: plugin } } : {};
    // The folder has a one-turn receipt. It cannot be carried to a successor as a lasting decision.
    const answer = verb === "ask" && item.state === "completed" && !(item.answers?.length === 1 && item.answers[0]?.question_id === PROJECT_FOLDER_QUESTION)
      ? item.answers?.map(({ values }) => values.length === 1 ? values[0] : format.list.text([...values])).filter(Boolean).join("\n")
      : undefined;
    const code = state === "failed" && item.error_code ? { error_code: item.error_code } : {};
    return [{ call_id: item.call_id, verb, ...(item.child_run ? { child_run: item.child_run, target: "" } : { target }), state, ...capability, ...hint, ...(named ? { provider: named.provider } : {}),
      ...(item.skill ? { skill: item.skill } : {}), ...(item.read_material_id ? { read_material_id: item.read_material_id } : {}), ...(reason ? { reason } : {}), ...(detail ? { detail } : {}), ...(failure ? { failure } : {}), ...code, ...(answer ? { answer } : {}), ...(item.answered_by_parent ? { answered_by_parent: true as const } : {}),
      ...memoryActivityResult(item),
      ...(item.at ? { at: item.at } : {}), ...(item.sequence !== undefined ? { sequence: item.sequence } : {}) }];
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

export function recoveryView(report: AgentRecoveryReport): AssistantRecovery {
  return { blockers: [...report.blockers], rounds: report.runs.filter(run => !run.subagent).map(run => ({ run_id: run.run_id, version: run.version, can_close: run.can_close,
    blockers: [...run.blockers], operations: run.operations.map(operation => ({ summary: operation.summary, outcome: operation.outcome })) })) };
}
