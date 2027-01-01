import { textDiffPages } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import type { TextDiff } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { StoredCard } from "./assistant-store.js";
import { personalInputText, type AgentQueuedInput } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { tryUiText, format, textArgs, listArg, say, t as uiText, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantTokenUsage } from "./assistant-usage-ledger.js";
import { workPartition } from "./assistant-service-shared.js";
import { readWorkbenchRef, readWorkbenchText, drawWithPluginWords } from "@molis-ai/molis-work-host-base";
import { actionDotPathValue, platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import { directoryKey, roundMaterialId } from "./assistant-external-sessions.js";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { RESULT_READERS } from "@molis-ai/molis-work-contracts/text-range";
import { AGENT_TOOLS, ROUND_TEXT_READER, reviewText, drawReviewDocument } from "@molis-ai/molis-work-service-agent-host";
import { brokenGuards, capabilityStepName, isAgentHostNotice, isAgentPeerNotice, standingCheckRuns, type AgentActivityKind, type AgentCheckRun, type AgentRoundChecks, type AgentRecoveryReport, type AgentRunView, type AgentStepOutcome, type AgentStopCategory, type AgentToolActivity, type AgentTurnView, readReviewWords, type AgentReviewRequest, type AgentReviewDecisions, type AgentReviewWords } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MODEL_FAILURE_TEXT_KEYS } from "@molis-ai/molis-work-contracts/services/models";
import { PROJECT_FOLDER_QUESTION, assistantMaterialVersion, type AssistantActivity, type AssistantRecovery, type AssistantRoundChecks, type AssistantWorkState, type AssistantWorkObject, type AssistantRoundDiagnostics, type AssistantActivityFailure, type AssistantPendingReview, type AssistantWorkView, type AssistantCard, type AssistantReviewDisplay, type AssistantReviewField } from "@molis-ai/molis-work-contracts/services/assistant";
import type { StoredRound, StoredWork } from "./assistant-store.js";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { compareTexts, isReviewDocumentReadable, isReviewWords, reviewTextChange, actionCardView, isRecord } from "@molis-ai/molis-work-plugin-sdk";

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

/** The opening comes from the round's original, never the model task (which
 * can include attachments and private context). Only its place comes from the transcript. */
export function spokenTurns(turns: readonly AgentTurnView[], opening: string): AgentTurnView[] {
  const first = turns.findIndex(turn => turn.kind === "user" && !turn.steer);
  return turns.flatMap((turn, index) => {
    if (index === first) return opening ? [{ ...turn, text: opening }] : [];
    // The conversation's own mark that a part came back: the round that takes the result up says what it was.
    if (turn.kind === "notice" && turn.self_update && !turn.text) return [];
    // Host notices are worded when drawn; a note with nothing for people is left out.
    if (turn.notice !== undefined && !isAgentPeerNotice(turn.notice) && !isAgentHostNotice(turn.notice)) return [];
    if (turn.steer && (turn.kind === "user" || turn.kind === "notice")) {
      const text = personalInputText(turn.text, turn.steer);
      if (text !== undefined) return [{ ...turn, kind: "user" as const, text }];
    }
    // The HTTP renderer adds localized HTML without mutating the frozen events.
    return [{ ...turn }];
  });
}

/** What waits and has something to show: a note of the Host's has no words for people, another session's update is named by whose it is. */
export const shownInQueue = (input: Pick<AgentQueuedInput, "text" | "source">): boolean => Boolean(input.text) || input.source === "peer";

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
      ...(frozen.thinking ? { thinking: frozen.thinking } : {}) } : null,
    materials: round.materials.map(material => ({ kind: material.kind,
      title: round.opening?.kind === "reask" && material.draft ? tryUiText("common.question.reask-draft") ?? material.title : material.title, explicit: material.explicit, ...(material.draft ? { draft: true } : {}),
      ...(material.object ? { object: { ...material.object } } : {}),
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

/** The title a change's output gives the object it made or changed: beside the id its action declares (`at`), else `{ id, title }` at the top or one level down. */
export function titleIn(output: unknown, id: string, at?: string): string | null {
  const titled = (value: unknown) => { const title = isRecord(value) ? (value as { title?: unknown }).title : undefined; return typeof title === "string" && title.trim() ? title.trim() : null; };
  const named = (value: unknown) => value && typeof value === "object" && (value as { id?: unknown }).id === id ? titled(value) : null;
  const beside = at?.includes(".") ? titled(actionDotPathValue(output, at.slice(0, at.lastIndexOf(".")))) : null;
  if (beside) return beside;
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
  "no-progress": "workbench.assistant-stop.no-progress",
} as const satisfies Readonly<Record<Exclude<AgentStopCategory, "turn-limit" | "model-failed">, string>>;

/**
 * Why a round stopped, in the person's words, from what the run says about its end: its category and, for a model call the provider
 * failed, the provider's reason, in the same words a single call gets. A limit is a boundary the round kept, not a crash: what it did
 * stays, and the person can let it go on. The run's `stop_reason` is for developers and is never read here.
 */
export function stopInWords(stop: Pick<AgentRunView, "stop_category" | "model_failure"> & Partial<Pick<AgentRunView, "phase">>, maxTurns?: number): string { return readWorkbenchRef(stopWords(stop, maxTurns)); }
/** The same words as data, for a page that reads them in its own language. */
export function stopWords(stop: Pick<AgentRunView, "stop_category" | "model_failure"> & Partial<Pick<AgentRunView, "phase">>, maxTurns?: number): Extract<OwnedTextRef, { readonly key: string }> {
  const category = stop.stop_category, owner = WORKBENCH_TEXT_OWNER.owner;
  // The runtime ends such a round only once nothing of it is unknown any more (`reconcile-required` until then).
  if (category === "outcome-unknown" && stop.phase === "failed") return { owner, key: "workbench.assistant-stop.outcome-checked" };
  if (category === "turn-limit") {
    if (maxTurns === undefined) return { owner, key: "workbench.assistant-stop.turn-budget" };
    return { owner, key: "workbench.assistant-stop.turn-limit", args: [{ name: "count", kind: "number", number: maxTurns, style: "decimal" }] };
  }
  if (category === "model-failed") return { owner, key: stop.model_failure ? MODEL_FAILURE_TEXT_KEYS[stop.model_failure] : "workbench.assistant-stop.model-error" };
  return { owner, key: category ? SIMPLE_STOP_KEYS[category] : "common.error.internal" };
}

/** A returned Memory tool can mean a pending candidate or no change; only its whole receipt says which, so a cut one is not read. */
function memoryActivityResult(item: AgentToolActivity): Partial<Pick<AssistantActivity, "verb" | "target" | "state" | "detail" | "memory_id">> {
  if (item.state !== "completed" || !["remember", "suggest-memory", "forget-memory", "erase-from-memory"].includes(item.name)) return {};
  if (!item.output || item.output_truncated) return { state: "unknown" };
  let result: unknown;
  try { result = JSON.parse(item.output); } catch { return { state: "unknown" }; }
  if (!isRecord(result)) return { state: "unknown" };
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
  if (!("applies" in result) || typeof result.applies !== "string" || !("memory_id" in result)) return { state: "unknown" };
  if (result.memory_id === "" && candidate) return { verb: "memory-suggest", target: "" };
  return typeof result.memory_id === "string" && result.memory_id.length > 0 && !candidate ? { memory_id: result.memory_id } : { state: "unknown" };
}

/**
 * The Agent tools' activity as the person reads it, keyed by a tool's name in the Agent Host's tool set or the runtime's own name for it
 * (`AGENT_TOOLS`; the side panel's browser tools are the runtime's, offered by the surface). Presenting stays here; the names are the set's.
 */
const ACTIVITY_WORDS: Readonly<Record<string, string>> = { "find-capabilities": "lookup", "read-capability": "read", "change-capability": "change", "change-reversible": "change", "ask-user": "ask",
  "suggest-action": "suggest",
  // A professional Agent's own tools, as the person reads them: on files and commands, never a business capability.
  "read": "file-read", "read-file": "file-read", "list": "file-list", "search": "file-search", "edit": "file-change", "edit-file": "file-change",
  "write": "file-change", "run-command": "command", "find-tools": "lookup-tools",
  "start-command": "start-command", "command-output": "command-output", "await-commands": "await-commands", "command-stop": "command-stop",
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

/** An attachment of an earlier round, by its name; one of several of that name also by which of them it is. */
const listedTarget = ({ title, nth }: NonNullable<AgentToolActivity["read_listed"]>) => nth === undefined ? title
  : `${title} · ${readWorkbenchText("workbench.assistant-source.attachment", undefined, [{ name: "n", kind: "number", number: nth, style: "decimal" }])}`;

/** A step whose end nobody saw: sent without an answer, or still going when its round was over. It may have happened, so it is neither done nor a failure to retry. */
export function doubtfulStep(item: Pick<AgentToolActivity, "state" | "error_code">, ended: boolean): boolean {
  return item.state === "unknown" || item.state === "failed" && (item.error_code === "EFFECT_RECONCILE_REQUIRED" || item.error_code === "actions.outcome_unknown") || ended && item.state === "started";
}

/** Activity in the person's terms: what was looked up, read or changed — not the tool log. */
export function presentActivity(activity: readonly AgentToolActivity[], ended = false, materials?: StoredRound["materials"], checks?: AgentRoundChecks): AssistantActivity[] {
  // One turned off meanwhile held nothing back: what became of the step is the step's own.
  const holding = new Map(checks?.runs.flatMap(one => one.when === "before-step" && one.call_id && (one.state === "stopped-step" || one.state === "not-run" && one.reason !== "turned-off") ? [[one.call_id, one] as const] : []));
  return activity.flatMap(item => {
    if (item.name === "reasoning" || item.name === "context-remaining") return [];
    if (item.activity_kind && NOT_OWN_STEPS.has(item.activity_kind)) return [];
    const source = item.name === ROUND_TEXT_READER || RESULT_READERS.includes(item.name);
    const verb = source ? "read" : desktopVerb(item, ACTIVITY_VERBS[item.name] ?? item.name);
    // A business capability read, changed or offered as a button: named by its provider and title, not by a tool.
    const capabilityName = !source ? capabilityStepName(item) : undefined, isCapability = capabilityName !== undefined, provider = isCapability ? item.capability?.provider : undefined;
    const compaction = compactionActivityWords(item);
    const target = item.read_listed ? listedTarget(item.read_listed) : source ? readTarget(item.read_material_id, materials) : isCapability ? capabilityName : compaction ? compaction.target : item.target;
    // Background child receipts arrive independently, joined by attempt in assistantChildActivity.
    const uncertain = doubtfulStep(item, ended), reason = item.state === "failed" && !uncertain ? (item.failure_reason ?? failureReason(item)) : undefined;
    const state = uncertain ? "unknown" as const : item.state;
    const { detail, failure } = compaction
      ? { detail: item.state === "failed" ? compaction.output : "" }
      : failedStep(item);
    const capability = isCapability && item.target ? { capability_id: item.target, ...(item.subject ? { subject: { ...item.subject } } : {}), ...(item.looked ? { looked: { ...item.looked, ids: [...item.looked.ids] } } : {}) } : {};
    // Where it went, for the page showing this conversation: read out of the plugin into it, or out of it into the plugin.
    const plugin = provider?.plugin_id && state === "completed" ? { kind: "plugin" as const, plugin_id: provider.plugin_id } : undefined, here = { kind: "assistant-composer" as const };
    const hint = plugin && verb === "read" ? { transfer_hint: { from: plugin, to: here } } : plugin && verb === "change" ? { transfer_hint: { from: here, to: plugin } } : {};
    // The folder has a one-turn receipt. It cannot be carried to a successor as a lasting decision.
    const answer = verb === "ask" && item.state === "completed" && !(item.answers?.length === 1 && item.answers[0]?.question_id === PROJECT_FOLDER_QUESTION)
      ? item.answers?.map(({ values }) => values.length === 1 ? values[0] : format.list.text([...values])).filter(Boolean).join("\n")
      : undefined;
    const code = state === "failed" && item.error_code ? { error_code: item.error_code } : {};
    const guard = state === "failed" ? holding.get(item.call_id) : undefined, held = guard ? { held_by: { name: guard.display_name, ...(guard.state === "not-run" ? { reason: guard.reason ?? "not-started" as const } : guard.output ? { said: guard.output } : {}) } } : {};
    const said = state === "unknown" && item.settled ? { settled: item.settled.outcome, said_at: item.settled.at } : {};
    return [{ call_id: item.call_id, verb, ...(item.child_run ? { child_run: item.child_run, target: "" } : { target }), state, ...capability, ...hint, ...(provider ? { provider: provider.title, title: item.capability!.title } : {}),
      ...(item.read_material_id ? { read_material_id: item.read_material_id } : {}), ...(item.read_listed ? { read_listed_id: item.read_listed.id } : {}), ...(reason ? { reason } : {}), ...(detail ? { detail } : {}), ...(failure ? { failure } : {}), ...code, ...(answer ? { answer } : {}), ...(item.answered_by_parent ? { answered_by_parent: true as const } : {}),
      ...memoryActivityResult(item), ...said, ...held,
      ...(item.at ? { at: item.at } : {}), ...(item.sequence !== undefined ? { sequence: item.sequence } : {}) }];
  });
}

/** What the round's checks found amiss or could not look at, as the page says it under the answer; nothing when all that ran passed. */
export function presentChecks(checks: AgentRoundChecks | undefined): { readonly checks: AssistantRoundChecks } | undefined {
  if (!checks) return undefined;
  const worst = [...standingCheckRuns(checks.runs, "after-changes").values()].flatMap(runs => (["failed", "not-run"] as const).map(state => runs.find(one => one.state === state)).find(Boolean) ?? []);
  const row = (state: "failed" | "not-run" | "broke") => ({ check_id, display_name, reason, exit_code, output }: AgentCheckRun) => ({ check_id, name: display_name, state, ...(state === "not-run" ? { reason: reason ?? "not-started" as const } : {}), ...(exit_code === undefined ? {} : { exit_code }), ...(output ? { output } : {}) });
  const amiss = [...worst.map(one => row(one.state === "not-run" ? "not-run" : "failed")(one)), ...brokenGuards(checks.runs).map(row("broke"))];
  return amiss.length || checks.unseen || checks.blind ? { checks: { amiss, ...(checks.unseen ? { unseen: checks.unseen } : {}), ...(checks.blind ? { blind: checks.blind } : {}) } } : undefined;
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

export function recoveryView(report: AgentRecoveryReport, steps: readonly AgentStepOutcome[] = []): AssistantRecovery {
  return { blockers: [...report.blockers], rounds: report.runs.filter(run => !run.subagent).map(run => ({ run_id: run.run_id, version: run.version, can_close: !report.blockers.length && !run.live && run.can_close,
    blockers: [...run.blockers], operations: run.operations.map(operation => ({ summary: operation.summary, outcome: operation.outcome })) })),
    steps: steps.map(({ call_id, outcome }) => ({ call_id, outcome })) };
}

/**
 * What sort of failure a step's refusal was (specs/visual-ui-experience ⑤, user 2026-10-23), from the code recorded with the step
 * (`error_code`), and for an input the capability's contract refused, which fields broke which rule, as the platform's validator recorded
 * them with the refusal (`error_fields`, paths and keywords, never the values). The page says it in the person's words and folds the text
 * itself away. An owner can declare its own kind. Without a declared kind or platform code the step stays unclassified.
 */
export function activityFailure(item: AgentToolActivity): AssistantActivityFailure | undefined {
  const code = item.error_code;
  const kind = item.error_kind ?? (code === "TOOL_ARGUMENTS_INVALID" ? "invalid" : code ? platformErrorKind(code) : undefined);
  if (!kind) return undefined;
  const fields = kind === "invalid" ? item.error_fields?.map(({ path, rule }) => ({ path, rule })) : undefined;
  return { kind, ...(fields?.length ? { fields } : {}) };
}

/** A failed step's own text (bounded, the runtime's code prefix dropped) and how it is classified; empty for any other step. */
export function failedStep(item: AgentToolActivity): { detail: string; failure?: AssistantActivityFailure } {
  const detail = item.state === "failed" && item.output ? cutHead(item.output.replace(/\s+/g, " ").trim().replace(/^[A-Z][A-Z_]+:\s*/, ""), 300) : "";
  return { detail, failure: item.state === "failed" ? activityFailure(item) : undefined };
}

/** A browser verb that was really a desktop step, as the person should read it. */
export function desktopVerb(item: Pick<AgentToolActivity, "surface">, verb: string): string {
  if (item.surface !== "desktop" || (verb !== "browser-look" && verb !== "browser-act" && verb !== "browser-list")) return verb;
  return verb === "browser-look" ? "computer-look" : verb === "browser-list" ? "computer-list" : "computer-act";
}

type Document = AgentReviewRequest["document"];

/** The fixed proposal in order, as plain pages: the same ones travel through the assistant and task card contracts. */
function reviewDiffFields(diff: TextDiff): Array<{ label: string; value: string; format: "diff" }> {
  if (diff.identical) return [{ label: uiText.text("workbench.agent-review.diff"), value: uiText.text("workbench.agent-review.unchanged"), format: "diff" }];
  return textDiffPages(diff, uiText.text("workbench.agent-review.no-newline"))
    .map(({ text, ...lines }) => ({ label: uiText.text("workbench.agent-review.diff-page", lines), value: text, format: "diff" }));
}

type RawReview = { summary: string; fields: AssistantPendingReview["fields"] };

/** The shared quoting punctuation, in the page's language: it is part of the sentence, never a spliced code character. */
const quoted = (value: string): OwnedTextRef => ({ owner: "workbench", key: "common.punctuation.quoted", args: [{ name: "value", kind: "text", text: value }] });

/** The Host's words on a review, read in the current language: data pieces as they are. */
export const reviewWordsText = (words: AgentReviewWords) => readReviewWords(words, text => say.text(text));

/** A card of a shape this version does not read (stored before its fields changed) is named unreadable, never read as it is. An edit names its file, and the queue says that its change is missing. */
const UNREADABLE: OwnedTextRef = { owner: "workbench", key: "workbench.agent-review.unreadable" };

const unreadable = (document: Document) => document.kind !== "text-edit" && !isReviewDocumentReadable(document);

/** The conversations under way on the same file, or none when the record of them cannot be read. */
const concurrentSessions = ({ concurrent_text }: Extract<Document, { kind: "text-edit" }>): readonly AgentReviewWords[] =>
  Array.isArray(concurrent_text) && concurrent_text.every(isReviewWords) ? concurrent_text : [];

/** What was asked, whole and as recorded, where no card shape can word it. */
const wholeDocument = (document: Document) => ({ label: say.text(reviewText("workbench.assistant-review.field.content")), value: JSON.stringify(document, null, 2) });

/** The original review words and data, also carried by the work line's task decision. */
export function describeReview(document: Document): RawReview {
  if (unreadable(document)) return { summary: say.text(UNREADABLE), fields: document.kind === "tool-operation" ? [] : [wholeDocument(document)] };
  switch (document.kind) {
    // Where the folder cannot be picked (a chat line), the card says which one a yes means.
    case "tool-operation": return drawReviewDocument(document, () => ({ summary: reviewWordsText(document.summary_text),
      fields: [...document.fields.map(field => ({ label: reviewWordsText(field.label_text) + (field.opens === undefined ? "" : ` · ${field.opens}`), value: field.value ?? reviewWordsText(field.value_text), ...(field.format === "exact" ? { format: field.format } : {}) })),
        ...(document.folders ? [{ label: say.text(reviewText("workbench.assistant-review.field.hand-folder")), value: document.folders.items.find(item => item.workspace_id === document.folders!.chosen)?.name ?? "" }] : [])] }));
    case "text-edit": {
      const change = reviewTextChange(document);
      return { summary: `${say.text(reviewText(document.exists ? "workbench.assistant-review.edit-file" : "workbench.assistant-review.create-file"))} ${document.target_path}`,
        fields: [...(change ? reviewDiffFields(change.proposed) : []), ...(concurrentSessions(document).length ? [{ label: say.text(reviewText("workbench.assistant-review.field.warning")), value: say.text({ owner: "workbench", key: "workbench.assistant-review.overlap-warning", args: textArgs({ sessions: listArg(concurrentSessions(document).map(reviewWordsText)) }) }) }] : [])] };
    }
    case "command": return { summary: say.text(reviewText(document.background ? "workbench.assistant-review.run-background" : "workbench.assistant-review.run-command")),
      fields: [{ label: say.text(reviewText("workbench.assistant-review.field.command")), value: [document.command, ...document.args].join(" ") }, { label: say.text(reviewText("workbench.assistant-review.field.directory")), value: document.cwd || "." }, ...(document.escalate ? [{ label: say.text(reviewText("workbench.assistant-review.field.warning")), value: say.text(reviewText("workbench.assistant-review.requires-elevation")) }] : []),
        ...(document.grants ? [{ label: say.text(reviewText("workbench.assistant-review.field.extra-access")), value: readReviewWords(grantWords(document.grants), text => say.text(text)) }] : [])] };
    case "mcp": return { summary: `MCP · ${document.server} · ${document.tool}`, fields: [{ label: say.text(reviewText("workbench.assistant-review.field.arguments")), value: document.arguments_json }] };
    case "rewind": return { summary: say.text(reviewText("workbench.assistant-review.rewind-checkpoint")), fields: document.files.map(file => ({ label: say.text(reviewText(REWIND_KEYS[file.change])), value: file.path })) };
    // The board's own titles: the next step is what the person lets start, the finished one is where it stands.
    case "step-continuation": return { summary: document.next.title, fields: document.finished ? [{ label: say.text(reviewText("workbench.assistant-review.field.finished-step")), value: document.finished.title }] : [] };
    case "file-changes": case "operation": return { summary: say.text(document.title_text), fields: ownerFields(document).map(({ label, value, format }) => ({ label: reviewWordsText(label), value: typeof value === "string" ? value : reviewWordsText(value), ...(format === "diff" ? { format } : {}) })) };
    default: return { summary: say.text(reviewText("workbench.assistant-review.operation-needs-approval")), fields: [wholeDocument(document)] };
  }
}

const REWIND_KEYS = {
  create: "workbench.assistant-review.field.rewind-create",
  delete: "workbench.assistant-review.field.rewind-delete",
  restore: "workbench.assistant-review.field.rewind-restore",
} as const;

type ReviewKey = Parameters<typeof reviewText>[0];

const plain = (key: ReviewKey, value: AgentReviewWords): AssistantReviewField => ({ label: [reviewText(key)], value });

const code = (key: ReviewKey, value: string, format: "sh" | "json"): AssistantReviewField => ({ label: [reviewText(key)], value, format });

/** A card in the words of whoever asks (another AI tool on this computer, a plugin): what it says, each file as what changes in it, and what a yes covers. */
function ownerFields(document: Extract<Document, { kind: "file-changes" | "operation" }>): AssistantReviewField[] {
  const files = document.kind === "file-changes" ? document.files.flatMap(({ path, before_text, after_text }): AssistantReviewField[] => [
    { label: [reviewText(before_text === null ? REWIND_KEYS.create : after_text === null ? REWIND_KEYS.delete : "workbench.assistant-review.edit-file")], value: [path] },
    ...reviewDiffFields(compareTexts(before_text ?? "", after_text ?? "")).map(({ label, value, format }) => ({ label: [label], value, format }))]) : [];
  return [...(document.fields ?? []).map((field): AssistantReviewField => ({ label: [field.label_text], value: [field.value ?? field.value_text] })), ...files,
    ...(document.boundary_text ? [plain("workbench.assistant-review.field.warning", [document.boundary_text])] : [])];
}

function grantWords(grants: NonNullable<Extract<Document, { kind: "command" }>["grants"]>): AgentReviewWords {
  const requests = grants.paths.map(grant => uiText.text(grant.access === "write" ? "workbench.assistant-review.grant-write" : "workbench.assistant-review.grant-read", { path: grant.path }));
  if (grants.network) requests.push(uiText.text("workbench.assistant-review.grant-network"));
  return [{ owner: "workbench", key: "common.generated.formatted", args: textArgs({ value: listArg(requests) }) }];
}

function displayReview(document: Document, raw: RawReview, titleOf: (value: string) => string | null): AssistantReviewDisplay {
  if (unreadable(document)) return { summary: [UNREADABLE], fields: raw.fields.map(field => plain("workbench.assistant-review.field.content", [field.value])) };
  switch (document.kind) {
    case "tool-operation": {
      const registered = document.plugin_review;
      const fields = document.fields.map((field): AssistantReviewField => {
        if (field.format) return { label: field.label_text, value: field.value ?? reviewWordsText(field.value_text), format: field.format };
        if (field.value_text || field.value === undefined) return { label: field.label_text, value: field.value_text ?? [] };
        if (field.opens !== undefined) return { label: field.label_text, value: [field.value], opens: field.opens };
        if (field.reads !== undefined) return { label: field.label_text, value: [field.value], reads: field.reads };
        const title = field.subject ? titleOf(field.value.trim()) : null;
        return { label: field.label_text, value: [title ? quoted(title) : field.value] };
      });
      return registered ? { summary: registered.title_text, fields: [
        ...registered.fields.map(field => ({ label: field.label_text, value: [field.value] })), ...fields,
      ] } : { summary: document.summary_text, fields };
    }
    case "command": return { summary: [reviewText(document.background ? "workbench.assistant-review.run-background" : "workbench.assistant-review.run-command")],
      fields: [code("workbench.assistant-review.field.command", raw.fields[0]!.value, "sh"), plain("workbench.assistant-review.field.directory", [document.cwd || "."]),
        ...(document.escalate ? [plain("workbench.assistant-review.field.warning", [reviewText("workbench.assistant-review.requires-elevation")])] : []),
        ...(document.grants ? [plain("workbench.assistant-review.field.extra-access", grantWords(document.grants))] : [])] };
    case "text-edit": {
      const fields: AssistantReviewField[] = raw.fields.flatMap(field => field.format === "diff"
        ? [{ label: [field.label], value: field.value, format: field.format }] : []);
      const sessions = concurrentSessions(document).map(reviewWordsText);
      if (sessions.length) {
        fields.push(plain("workbench.assistant-review.field.warning", [{ owner: "workbench", key: "workbench.assistant-review.overlap-warning", args: textArgs({ sessions: listArg(sessions) }) }]));
      }
      return { summary: [reviewText(document.exists ? "workbench.assistant-review.edit-file" : "workbench.assistant-review.create-file"), " ", document.target_path], fields };
    }
    case "mcp": return { summary: [raw.summary], fields: [code("workbench.assistant-review.field.arguments", document.arguments_json, "json")] };
    case "rewind": return { summary: [reviewText("workbench.assistant-review.rewind-checkpoint")], fields: document.files.map(file => plain(REWIND_KEYS[file.change], [file.path])) };
    case "step-continuation": return { summary: [document.next.title], fields: document.finished ? [plain("workbench.assistant-review.field.finished-step", [document.finished.title])] : [] };
    case "file-changes": case "operation": return { summary: [document.title_text], fields: ownerFields(document) };
    default: return { summary: [reviewText("workbench.assistant-review.operation-needs-approval")], fields: [plain("workbench.assistant-review.field.content", [raw.fields[0]!.value])] };
  }
}

/** What was asked, as the person's line keeps it once it is settled. A command says which one, since they are all asked in the same words. */
export function settledWords(document: Document): AgentReviewWords {
  const raw = describeReview(document), { summary } = displayReview(document, raw, () => null);
  return document.kind === "command" && raw.fields[0]?.value ? [...summary, " ", raw.fields[0].value] : summary;
}

const displays = new WeakMap<object, AssistantReviewDisplay>();

export const assistantReviewDisplay = (review: AssistantPendingReview | NonNullable<AssistantWorkView["unsettled_writes"]>[number]) => displays.get(review);

/** A write nobody knows the outcome of, as its card had it (`AssistantWorkView.unsettled_writes`). */
export function projectUnsettledWrite({ review_id, reference, run, document }: Parameters<typeof projectAssistantReview>[0]): NonNullable<AssistantWorkView["unsettled_writes"]>[number] {
  const raw = describeReview(document), write = { review_id, version: reference.version, run_id: run?.run_id ?? null, ...raw };
  displays.set(write, displayReview(document, raw, () => null));
  return write;
}

/** Language changes use this view's trusted copy. The review record, its fields and the decision keep their established shapes. */
export function projectAssistantReview(request: AgentReviewRequest, titleOf: (value: string) => string | null, decisions: AgentReviewDecisions): AssistantPendingReview {
  const { document } = request;
  const raw = describeReview(document), display = displayReview(document, raw, titleOf);
  const pending: AssistantPendingReview = { review_id: request.review_id, version: request.reference.version, reference: request.reference, decisions, kind: document.kind, run_id: request.run?.run_id ?? null, ...raw,
    requested_at: request.requested_at, ...(document.kind === "tool-operation" && document.tool === "delegate-work" ? { hand_over: { ...(document.sends ? { sends: document.sends } : {}), ...(document.folders ? { folders: document.folders } : {}), ...(document.lasting_only ? { lasting_only: true as const } : {}) } } : {}),
    ...(document.kind === "command" && document.same_files ? { same_files: document.same_files } : {}) };
  displays.set(pending, display);
  if (request.later?.length) pending.later = request.later.map(({ step_id, version, document: other }) => Object.assign(
    projectAssistantReview({ ...request, reference: { ...request.reference, version }, document: other, later: undefined }, titleOf, decisions), { step_id }));
  return pending;
}

/** A card as its page gets it, in the words of the plugin whose action it is. */
export const cardView = (card: StoredCard): AssistantCard => drawWithPluginWords(card.text_owner?.owner, () => actionCardView(card));
