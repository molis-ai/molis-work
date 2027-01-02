import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentToolActivity } from "@molis-ai/molis-work-contracts/services/agent-host";
import { explainCodingFailure, type FailureFacts } from "../words.js";
import { RESULT_READERS, ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";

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
    "board-open": "coding.call.board-open",
    "board-plan": "coding.call.board-plan",
    "board-wait": "coding.call.board-wait",
    context: "coding.call.context",
    "find-tools": "coding.call.find-tools",
    submit: "coding.call.submit",
    suggest: "coding.call.suggest",
    "find-capabilities": "coding.call.find-capabilities",
    "read-capability": "coding.call.read-capability",
    "change-capability": "coding.call.change-capability",
    "read-text": "coding.call.read-text",
    "mcp-list": "coding.call.mcp-list",
    "mcp-read": "coding.call.mcp-read",
    "surface-list": "coding.call.surface-list",
    "browser-look": "coding.call.browser-look",
    "browser-act": "coding.call.browser-act",
    "computer-look": "coding.call.computer-look",
    "computer-act": "coding.call.computer-act",
    "memory-keep": "coding.call.memory-keep",
    "memory-list": "coding.call.memory-list",
    "memory-forget": "coding.call.memory-forget",
    "memory-erase": "coding.call.memory-erase",
    "memory-suggest": "coding.call.memory-suggest",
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
    "board-open": "coding.call.board-open.doing",
    "board-plan": "coding.call.board-plan.doing",
    "board-wait": "coding.call.board-wait.doing",
    context: "coding.call.context.doing",
    "find-tools": "coding.call.find-tools.doing",
    submit: "coding.call.submit.doing",
    suggest: "coding.call.suggest.doing",
    "find-capabilities": "coding.call.find-capabilities.doing",
    "read-capability": "coding.call.read-capability.doing",
    "change-capability": "coding.call.change-capability.doing",
    "read-text": "coding.call.read-text.doing",
    "mcp-list": "coding.call.mcp-list.doing",
    "mcp-read": "coding.call.mcp-read.doing",
    "surface-list": "coding.call.surface-list.doing",
    "browser-look": "coding.call.browser-look.doing",
    "browser-act": "coding.call.browser-act.doing",
    "computer-look": "coding.call.computer-look.doing",
    "computer-act": "coding.call.computer-act.doing",
    "memory-keep": "coding.call.memory-keep.doing",
    "memory-list": "coding.call.memory-list.doing",
    "memory-forget": "coding.call.memory-forget.doing",
    "memory-erase": "coding.call.memory-erase.doing",
    "memory-suggest": "coding.call.memory-suggest.doing",
  } as const;
  const COUNT: Partial<Record<keyof typeof VERB | "other", string>> = {
    ask: "coding.call.ask.count",
    "command-output": "coding.call.command-output.count",
    "command-stop": "coding.call.command-stop.count",
    compact: "coding.call.compact.count",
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
    "mcp-read": "coding.call.mcp-read.count",
    "read-capability": "coding.call.read-capability.count",
    "change-capability": "coding.call.change-capability.count",
    "browser-look": "coding.call.browser-look.count",
    "browser-act": "coding.call.browser-act.count",
    "computer-look": "coding.call.computer-look.count",
    "computer-act": "coding.call.computer-act.count",
  };
  type CallKind = {
    readonly key: keyof typeof VERB | "other";
    readonly icon: string;
    /** How a run of them is counted; `aside` is the AI's own housekeeping (its board, its tools), which the process line leaves to its rows. */
    readonly tally: "targets" | "calls" | "" | "aside";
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
    "delegate-work": kind("dispatch", "workflow"),
    "follow-up-delegated-work": kind("steer", "workflow"),
    "await-subagents": kind("await-subagents", "clock", ""),
    "steer-subagent": kind("steer", "workflow"),
    "board-read": kind("board-read", "list", "aside"),
    "board-open": kind("board-open", "list", "aside"),
    "board-plan": kind("board-plan", "list", "aside"),
    "board-report": kind("board-report", "list", "aside"),
    "board-wait": kind("board-wait", "clock", "aside"),
    "context-remaining": kind("context", "clock", "aside"),
    "find-tools": kind("find-tools", "search", "aside"),
    "submit-result": kind("submit", "list", "aside"),
    "suggest-action": kind("suggest", "zap", "aside"),
    // The platform's gateway: what the space has is looked up, read and used through these (decision 118).
    "find-capabilities": kind("find-capabilities", "search", "aside"),
    "read-capability": kind("read-capability", "file"),
    "change-capability": kind("change-capability", "zap"),
    // The same to the person: this one the platform could undo, so it did not ask.
    "change-reversible": kind("change-capability", "zap"),
    // A directory of the round or a material read on, named by its label (`stepTarget`, timeline.ts).
    ...Object.fromEntries([ROUND_TEXT_READER, ...RESULT_READERS].map(name => [name, kind("read-text", "file", "aside")])),
    "list-mcp-resources": kind("mcp-list", "list", "aside"),
    "read-mcp-resource": kind("mcp-read", "file"),
    // The side panel's browser. The same tools reach the computer's applications (`ON_COMPUTER`).
    "surface-list": kind("surface-list", "search", "aside"),
    "surface-observe": kind("browser-look", "globe"),
    "surface-act": kind("browser-act", "globe"),
    "start-command": kind("start-command", "terminal"),
    "command-output": kind("command-output", "terminal"),
    "command-stop": kind("command-stop", "terminal"),
    "await-commands": kind("await-commands", "clock", ""),
    "session-send": kind("session-send", "share"),
    remember: kind("memory-keep", "sparkles", ""),
    "list-memories": kind("memory-list", "sparkles", "aside"),
    "forget-memory": kind("memory-forget", "sparkles", ""),
    "erase-from-memory": kind("memory-erase", "sparkles", ""),
    "suggest-memory": kind("memory-suggest", "sparkles", ""),
    // The Host's own activities, by the ids it gives them; the words come from the keys.
    compaction: kind("compact", "clock"),
    "continue-writing": kind("continue", "sparkles", ""),
    "sleep-wait": kind("sleep", "clock"),
    "model-switch": kind("model-switch", "sparkles"),
  };
  const ON_COMPUTER: Record<string, CallKind> = { "surface-observe": kind("computer-look", "system"), "surface-act": kind("computer-act", "system") };
  /*
   * The code-intelligence tool is scoped per round (`coding.find-symbol-<scope>`, so one Runtime can hold more than one
   * pack); the timeline shows what it does, never the internal name with the scope in it.
   */
  const symbols = kind("find-symbol", "search");
  const named = (name: string): CallKind => name.startsWith("coding.find-symbol") ? symbols : other(name);
  /** A call the timeline has no words for reads as its own name. */
  const other = (name: string): CallKind =>
    ({ key: "other", icon: "activity", tally: "calls", verb: name, get doing() { return uiText.text("coding.call.other.doing", { name }); } });
  const kindOf = ({ name, surface }: { readonly name: string; readonly surface?: string }): CallKind =>
    (surface === "desktop" ? ON_COMPUTER[name] : undefined) ?? KIND[name] ?? named(name);
  /** "读取 4 个文件" / "Files read: 4" for a run of one kind; a kind that is not counted is just its verb. */
  const tally = (entry: CallKind, count: number) => entry.tally === "" || entry.tally === "aside" ? entry.verb
    : readText(COUNT[entry.key]!, { count, name: entry.verb });
  const explainFailure = (input: FailureFacts) => explainCodingFailure(input, readText);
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
  /** The results panel names each call like the timeline. A tool response alone never says the task passed. */
  const subtaskActivity = (item: Pick<AgentToolActivity, "name" | "surface" | "state" | "settled" | "ended_by">, running: boolean) => {
    const what = kindOf(item).verb;
    if (item.settled) return readText(item.settled.outcome === "completed" ? "coding.reading.checked-done" : "coding.reading.checked-failed", { what });
    const state = item.ended_by === "person-declined" ? "common.reading.step-declined"
      : item.ended_by === "round-ended" ? "common.reading.step-not-run"
      : item.state === "started" && running ? "common.run-state.running"
      : item.state === "completed" ? "coding.sub.activity-returned"
      : item.state === "failed" ? "coding.timeline.failed" : "coding.timeline.no-result";
    return what + " · " + readText(state);
  };
  return { KIND, kindOf, explainFailure, toolHint, other, named, tally, subtaskActivity, t: readText };
}
