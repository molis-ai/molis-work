import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentStopCategory } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { ModelProviderCheckReason } from "@molis-ai/molis-work-contracts/modules/model-providers";

/** What a run or subagent says about its failure, all structured: the explanation is read from these and nothing else. */
export interface FailureFacts {
  readonly error_code?: string;
  readonly stop_category?: AgentStopCategory;
  readonly model_failure?: ModelProviderCheckReason;
}
/**
 * The words the Coding timeline reads tool calls and failures with, from Coding's language files.
 */

export function codingTimelineWords(readText: (text: string, values?: Record<string, string | number>) => string) {
  /**
   * One kind of call: the verb its row starts with, what the live line says while it runs, and how a run of them is
   * counted in the summary — by distinct target (files, directories), by call, or not at all.
   */
  const VERB = {
    ask: "coding.call.ask",
    "await-commands": "coding.call.await-commands",
    "await-subagents": "coding.call.await-subagents",
    "board-read": "coding.call.board-read",
    "board-report": "coding.call.board-report",
    "command-output": "coding.call.command-output",
    "command-stop": "coding.call.command-stop",
    compact: "coding.call.compact",
    continue: "coding.call.continue",
    correct: "coding.call.correct",
    subagent: "coding.field.subtask",
    dispatch: "coding.call.dispatch",
    edit: "coding.call.edit",
    glob: "coding.call.glob",
    list: "coding.call.list",
    "model-switch": "coding.call.model-switch",
    read: "coding.call.read",
    run: "coding.call.run",
    search: "coding.call.search",
    "session-send": "coding.call.session-send",
    sleep: "coding.call.sleep",
    "start-command": "coding.call.start-command",
    steer: "coding.call.steer",
    think: "coding.call.think",
    write: "coding.call.write",
    "find-symbol": "coding.call.find-symbol",
  } as const;
  const DOING = {
    ask: "coding.call.ask.doing",
    "await-commands": "coding.call.await-commands.doing",
    "await-subagents": "coding.call.await-subagents.doing",
    "board-read": "coding.call.board-read.doing",
    "board-report": "coding.call.board-report.doing",
    "command-output": "coding.call.command-output.doing",
    "command-stop": "coding.call.command-stop.doing",
    compact: "coding.call.compact.doing",
    continue: "coding.call.continue.doing",
    correct: "coding.call.correct.doing",
    subagent: "coding.call.subagent.doing",
    dispatch: "coding.call.dispatch.doing",
    edit: "coding.call.edit.doing",
    glob: "coding.call.glob.doing",
    list: "coding.call.list.doing",
    "model-switch": "coding.call.model-switch.doing",
    read: "coding.call.read.doing",
    run: "coding.call.run.doing",
    search: "coding.call.search.doing",
    "session-send": "coding.call.session-send.doing",
    sleep: "coding.call.sleep.doing",
    "start-command": "coding.call.start-command.doing",
    steer: "coding.call.steer.doing",
    think: "coding.call.think.doing",
    write: "coding.call.write.doing",
    "find-symbol": "coding.call.find-symbol.doing",
  } as const;
  const COUNT: Partial<Record<keyof typeof VERB | "other", string>> = {
    ask: "coding.call.ask.count",
    "board-report": "coding.call.board-report.count",
    "command-output": "coding.call.command-output.count",
    "command-stop": "coding.call.command-stop.count",
    compact: "coding.call.compact.count",
    correct: "coding.call.correct.count",
    dispatch: "coding.call.dispatch.count",
    edit: "coding.call.edit.count",
    glob: "coding.call.glob.count",
    list: "coding.call.list.count",
    "model-switch": "coding.call.model-switch.count",
    other: "coding.call.other.count",
    read: "coding.call.read.count",
    run: "coding.call.run.count",
    search: "coding.call.search.count",
    "session-send": "coding.call.session-send.count",
    sleep: "coding.call.sleep.count",
    "start-command": "coding.call.start-command.count",
    steer: "coding.call.steer.count",
    write: "coding.call.write.count",
    "find-symbol": "coding.call.find-symbol.count",
  };
  type CallKind = {
    readonly key: keyof typeof VERB | "other";
    readonly icon: string;
    readonly tally: "targets" | "calls" | "";
    readonly verb: string;
    readonly doing: string;
  };
  const kind = (key: keyof typeof VERB, icon: string, tally: CallKind["tally"] = "calls"): CallKind =>
    ({ key, icon, tally, get verb() { return readText(VERB[key]); }, get doing() { return readText(DOING[key]); } });
  const read = kind("read", "file", "targets"), search = kind("search", "search"), list = kind("list", "folder", "targets");
  const KIND: Record<string, CallKind> = {
    read, "read-file": read,
    edit: kind("edit", "edit", "targets"),
    write: kind("write", "edit", "targets"),
    "run-command": kind("run", "terminal"),
    grep: search, search,
    glob: kind("glob", "search"),
    list, "list-directory": list,
    "ask-user": kind("ask", "question"),
    reasoning: kind("think", "sparkles", ""),
    subagent: kind("subagent", "workflow", ""),
    "dispatch-subagent": kind("dispatch", "workflow"),
    "await-subagents": kind("await-subagents", "clock", ""),
    "steer-subagent": kind("steer", "workflow"),
    "board-read": kind("board-read", "list", ""),
    "board-report": kind("board-report", "list"),
    "start-command": kind("start-command", "terminal"),
    "command-output": kind("command-output", "terminal"),
    "command-stop": kind("command-stop", "terminal"),
    "await-commands": kind("await-commands", "clock", ""),
    "session-send": kind("session-send", "share"),
    // The Host's own activities, by the ids it gives them; the words come from the keys.
    compaction: kind("compact", "clock"),
    "tool-call-repair": kind("correct", "circle-alert"),
    "continue-writing": kind("continue", "sparkles", ""),
    "sleep-wait": kind("sleep", "clock"),
    "model-switch": kind("model-switch", "sparkles"),
  };
  /*
   * The code-intelligence tool is scoped per round (`coding.find-symbol-<scope>`, so one Runtime can hold more than one
   * pack); the timeline shows what it does, never the internal name with the scope in it.
   */
  const symbols = kind("find-symbol", "search");
  const named = (name: string): CallKind => name.startsWith("coding.find-symbol") ? symbols : other(name);
  /** A call the timeline has no words for reads as its own name. */
  const other = (name: string): CallKind =>
    ({ key: "other", icon: "activity", tally: "calls", verb: name, get doing() { return uiText.text("coding.call.other.doing", { name }); } });
  /** "读取 4 个文件" / "Files read: 4" for a run of one kind; a kind that is not counted is just its verb. */
  const tally = (entry: CallKind, count: number) => entry.tally === "" ? entry.verb
    : readText(COUNT[entry.key]!, { count, name: entry.verb });
  const FAILURE_KEYS = {
    "not-authorized": ["coding.failure.not-authorized", "coding.failure.not-authorized.hint"],
    room: ["coding.failure.room", "coding.failure.room.hint"],
    "too-large": ["coding.failure.too-large", "coding.failure.too-large.hint"],
    compaction: ["coding.failure.compaction", "coding.failure.compaction.hint"],
    context: ["coding.failure.context", "coding.failure.context.hint"],
    credential: ["coding.failure.credential", "coding.failure.credential.hint"],
    denied: ["coding.failure.denied", "coding.failure.denied.hint"],
    permission: ["coding.failure.permission", "coding.failure.permission.hint"],
    quota: ["coding.failure.quota", "coding.failure.quota.hint"],
    "rate-limit": ["coding.failure.rate-limit", "coding.failure.rate-limit.hint"],
    server: ["coding.failure.server", "coding.failure.server.hint"],
    provider: ["coding.failure.provider", "coding.failure.provider.hint"],
    quiet: ["coding.failure.quiet", "coding.failure.quiet.hint"],
    timeout: ["coding.failure.timeout", "coding.failure.timeout.hint"],
    network: ["coding.failure.network", "coding.failure.network.hint"],
    budget: ["coding.failure.budget", "coding.failure.budget.hint"],
    turns: ["coding.failure.turns", "coding.failure.turns.hint"],
    response: ["coding.failure.response", "coding.failure.response.hint"],
    refused: ["coding.failure.refused", "coding.failure.refused.hint"],
    truncated: ["coding.failure.truncated", "coding.failure.truncated.hint"],
    guardrail: ["coding.failure.guardrail", "coding.failure.guardrail.hint"],
    "guardrail-error": ["coding.failure.guardrail-error", "coding.failure.guardrail-error.hint"],
    protected: ["coding.failure.protected", "coding.failure.protected.hint"],
    storage: ["coding.failure.storage", "coding.failure.storage.hint"],
    memory: ["coding.failure.memory", "coding.failure.memory.hint"],
    "compaction-cancelled": ["coding.failure.compaction-cancelled", "coding.failure.compaction-cancelled.hint"],
    unconfirmed: ["coding.failure.unconfirmed", "coding.failure.unconfirmed.hint"],
    question: ["coding.failure.question", "coding.failure.question.hint"],
    suggestion: ["coding.failure.suggestion", "coding.failure.suggestion.hint"],
    supplement: ["coding.failure.supplement", "coding.failure.supplement.hint"],
    interrupted: ["coding.failure.interrupted", "coding.failure.interrupted.hint"],
  } as const;
  type FailureKind = keyof typeof FAILURE_KEYS;
  // Why the provider failed a model call is the platform's reading (`model_failure`, the same for a single call); Coding only says it.
  const MODEL_FAILURE: Readonly<Record<ModelProviderCheckReason, FailureKind>> = {
    key_rejected: "denied", permission_denied: "permission", quota_exhausted: "quota", rate_limited: "rate-limit",
    request_refused: "provider", provider_failed: "server", unreachable: "network", keyless_remote: "provider", timed_out: "timeout",
    response_invalid: "response", context_overflow: "context", content_refused: "refused", output_truncated: "truncated", check_failed: "provider",
  };
  // Runtime codes that are not the provider's and say more than `stop_category` does.
  const SPECIFIC_ERROR_CODE: Readonly<Record<string, FailureKind>> = {
    EFFECT_NOT_AUTHORIZED: "not-authorized",
    RESOURCE_CAPACITY_FULL: "room",
    RESOURCE_LIMIT_EXCEEDED: "too-large",
    CONTEXT_COMPACTION_INVALID: "compaction",
  };
  // Every end that is not a plain stop or cancel has its words (those two only restate the round's title).
  const STOP_CATEGORY_FAILURE: Readonly<Record<Exclude<AgentStopCategory, "stopped" | "cancelled">, FailureKind>> = {
    "model-idle": "quiet",
    "time-limit": "timeout",
    "compaction-failed": "compaction",
    "compaction-cancelled": "compaction-cancelled",
    "room-full": "room",
    "turn-limit": "turns",
    budget: "budget",
    "model-error": "provider",
    "model-failed": "provider",
    "memory-permission": "memory",
    interrupted: "interrupted",
    guardrail: "guardrail",
    "guardrail-error": "guardrail-error",
    "outcome-unknown": "unconfirmed",
    "path-protected": "protected",
    "storage-unavailable": "storage",
    "question-unreadable": "question",
    "suggestion-unreadable": "suggestion",
    "supplement-unavailable": "supplement",
  };
  /**
   * Explain a failed run or subagent strictly from its structured fields: the provider's reason, the runtime's code, the stop's
   * category (decisions 90 & 97); free-text stop reasons are never read.
   */
  const failureKindOf = (input: FailureFacts): FailureKind | null => {
    if (input.model_failure) return MODEL_FAILURE[input.model_failure];
    const code = input.error_code;
    if (code) {
      if (SPECIFIC_ERROR_CODE[code]) return SPECIFIC_ERROR_CODE[code]!;
      if (code.startsWith("CREDENTIAL_")) return "credential";
      if (code.startsWith("CONTEXT_COMPACTION")) return "compaction";
    }
    const category = input.stop_category;
    return category && category !== "stopped" && category !== "cancelled" ? STOP_CATEGORY_FAILURE[category] : null;
  };
  const explainFailure = (input: FailureFacts) => {
    const kind = failureKindOf(input);
    if (!kind) return null;
    return {
      titleKey: FAILURE_KEYS[kind][0],
      hintKey: FAILURE_KEYS[kind][1],
      title: readText(FAILURE_KEYS[kind][0]),
      hint: readText(FAILURE_KEYS[kind][1]),
    };
  };
  /**
   * What a runtime refusal on one tool call means, in words, above its raw output. Only codes whose meaning is fixed:
   * the raw `CODE: message` stays below for the exact path, line and kind.
   */
  const toolHint = (code: string | undefined): string => {
    return code === "WORKSPACE_SECRET_DETECTED" ? uiText.text("coding.tool-hint.secret")
      : code === "PATCH_BASE_CHANGED" || code === "WORKSPACE_NOT_OBSERVED" ? uiText.text("coding.tool-hint.stale")
      : code === "COMMAND_DENIED" ? uiText.text("coding.tool-hint.denied")
      : code === "RESOURCE_CAPACITY_FULL" ? uiText.text("coding.tool-hint.room")
      : "";
  };
  return { KIND, explainFailure, toolHint, other, named, tally, t: readText };
}
