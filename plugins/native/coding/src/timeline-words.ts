import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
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
  const failure = (pattern: RegExp, title: string, hint: string) => [pattern, title, hint, () => ({ title: uiText.text(title), hint: uiText.text(hint) })] as const;
  // 兜底（决定 90）：运行时的失败原因只有文字时，按它自己的错误码归类；结果只决定给哪条说明，不做别的决定。
  const FAILURES = [
    // The model went silent or the connection dropped mid-answer: not a settings problem, and what was done is kept.
    failure(/MODEL_NETWORK_FAILED.*(timeout|went quiet)/i, "coding.failure.quiet", "coding.failure.quiet.hint"),
    failure(/MODEL_NETWORK_FAILED.*(terminated|reset|hang up)/i, "coding.failure.dropped", "coding.failure.dropped.hint"),
    failure(/MODEL_NETWORK_FAILED|NETWORK_|ENOTFOUND|ECONN|ETIMEDOUT|DNS/i, "coding.failure.network", "coding.failure.network.hint"),
    failure(/TIMEOUT|超时/i, "coding.failure.timeout", "coding.failure.timeout.hint"),
    failure(/CREDENTIAL_/i, "coding.failure.credential", "coding.failure.credential.hint"),
    failure(/MODEL_HTTP_ERROR.*(429|rate)|rate.?limit/i, "coding.failure.rate-limit", "coding.failure.rate-limit.hint"),
    failure(/MODEL_HTTP_ERROR.*\(5\d\d\)/i, "coding.failure.server", "coding.failure.server.hint"),
    failure(/MODEL_HTTP_ERROR.*\((401|403)\)/i, "coding.failure.denied", "coding.failure.denied.hint"),
    failure(/MODEL_HTTP_ERROR|MODEL_NOT_FOUND|MODEL_PROTOCOL_UNSUPPORTED|MODEL_PARAM_UNSUPPORTED/i, "coding.failure.provider", "coding.failure.provider.hint"),
    failure(/MODEL_CONTEXT_OVERFLOW|MODEL_REQUEST_TOO_LARGE|CONTEXT_BUDGET_EXCEEDED/i, "coding.failure.context", "coding.failure.context.hint"),
    failure(/CONTEXT_COMPACTION_INVALID/i, "coding.failure.compaction", "coding.failure.compaction.hint"),
    // What the Home is handling at once has filled the pool: not this round's own limit. The runtime gives it its own code.
    failure(/RESOURCE_CAPACITY_FULL/i, "coding.failure.room", "coding.failure.room.hint"),
    // One piece too large, too many staged at once, one import too big: a new round does not get past it, splitting does.
    failure(/RESOURCE_LIMIT_EXCEEDED/i, "coding.failure.too-large", "coding.failure.too-large.hint"),
    failure(/AGENT_BUDGET_EXCEEDED|MODEL_BUDGET_EXCEEDED/i, "coding.failure.budget", "coding.failure.budget.hint"),
    failure(/too many tool turns/i, "coding.failure.turns", "coding.failure.turns.hint"),
    failure(/MODEL_RESPONSE_INVALID|MODEL_STRUCTURED_INVALID|MODEL_TOOL_NOT_DECLARED/i, "coding.failure.response", "coding.failure.response.hint"),
    failure(/MODEL_REFUSED/i, "coding.failure.refused", "coding.failure.refused.hint"),
    failure(/MODEL_OUTPUT_TRUNCATED/i, "coding.failure.truncated", "coding.failure.truncated.hint"),
  ];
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
  return { KIND, FAILURES, toolHint, other, named, tally, t: readText };
}
