import "./fixtures/host-provisions-source.js";
import assert from "node:assert/strict";
import test from "node:test";
import { assistantChildActivity, type AssistantActivity, type AssistantRoundResult, type AssistantWorkObject } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentCheckRun, AgentRoundChecks, AgentSubagentView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { format, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { withPageText } from "./fixtures/page-text.js";
import { agentToolActivityKind, applyRunEvent, applyToolFailures, emptyPrologueStreamState, type ToolFailureRecords, type PrologueEvent, type PrologueRunPort } from "@molis-ai/molis-work-service-agent-host/testing";
import { runStreamState } from "../horizontal/agent-host/dist/adapters/prologue-stream.js";
import { nameCapabilitySteps } from "../horizontal/agent-host/dist/adapters/prologue-stream-helpers.js";
import { identityKey } from "../horizontal/agent-host/dist/adapters/prologue-action-invocation.js";
import { GUARDED_TOOL_NAMES } from "../horizontal/agent-host/dist/adapters/internal-ids.js";
import { PrologueRunStore, type RunRecord } from "../horizontal/agent-host/dist/adapters/prologue-run-store.js";
import { presentChecks, roundDiagnostics } from "../horizontal/assistant/dist/assistant-present.js";
import { presentActivity } from "../horizontal/assistant/dist/assistant-service.js";
import { readRoundFiles } from "../horizontal/assistant/dist/assistant-round-projection.js";
import { roundDirectory } from "@molis-ai/molis-work-service-agent-host";
import { roundMaterialId } from "../horizontal/assistant/dist/assistant-external-sessions.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";

// The panel translates a tool name or leaves it out.
test("every tool a round with actions can be given reads in the person's words in the panel, or is left out", () => {
  const process = assistantModule("process", { t: { text: (key: string) => key } });
  for (const name of GUARDED_TOOL_NAMES) {
    const kind = agentToolActivityKind(name);
    const [shown] = presentActivity([{ call_id: "c", name, ...(kind ? { activity_kind: kind } : {}), target: "", state: "completed", summary: "", at: null }]);
    if (!shown) continue;
    assert.notEqual(shown.verb, name, `${name} reaches the panel under its own name`);
    const line = process.activityLine(shown);
    assert.ok(line.toLowerCase().includes("workbench.assistant-process." + shown.verb + "."), `the panel has no words for ${shown.verb} (${name})`);
  }
});

test("a returned child updates only the matching attempt, even after the next one succeeds", () => {
  const first = { session_id: "refund", run_id: "check-source" };
  const parent = { session_id: "work", run_id: "request" };
  const step: AssistantActivity = { call_id: "read", verb: "child", target: "", state: "unknown", child_run: first };
  const round = { run_id: parent.run_id, activity: [step] };
  const child: AgentSubagentView = {
    subagent_id: "reader", parent_run: parent, child_run: first, role_id: "role", execution: "read-only",
    task: "核对退款", state: "running", result: null, workspace_path: null,
  };
  assert.equal(assistantChildActivity(round, [child])[0]!.state, "started");
  const later = { ...child, child_run: { ...first, run_id: "check-again" }, state: "completed" as const };
  for (const foreign of [later, { ...child, parent_run: { ...parent, run_id: "other" } }, { ...child, child_run: { ...first, session_id: "other" } }]) {
    assert.deepEqual(assistantChildActivity(round, [foreign]), [step]);
  }
  const attempts: AgentSubagentView = { ...later, budget: { attempt: 2, max_attempts: 2,
    prior_attempts: [{ attempt: 1, run_id: first.run_id, state: "cancelled" }] } };
  const cancelled = assistantChildActivity(round, [attempts]);
  assert.deepEqual(cancelled, [{ ...step, target: child.task, state: "failed", error_code: "CANCELLED" }]);
  assert.deepEqual(assistantChildActivity({ ...round, activity: cancelled }, [child]), cancelled, "a delayed running snapshot cannot undo the receipt");
  assert.equal(assistantChildActivity(round, [{ ...child, state: "reconcile-required" }])[0]!.state, "unknown");
  assert.equal(assistantChildActivity(round, [{ ...child, state: "completed" }])[0]!.state, "completed");
  assert.equal(step.state, "unknown");
});

test("child steps and diagnostics use the current language and distinguish all terminal states", () => {
  const panel = assistantModule("process", { t: uiText });
  const activity = (["started", "completed", "failed", "failed", "unknown"] as const).map((state, index) => ({
    call_id: "child-" + index, name: "subagent", target: "reviewer", state, at: null, summary: "",
    ...(index === 3 ? { error_code: "CANCELLED" } : {}),
  }));
  const shown = presentActivity(activity);
  assert.equal(shown.length, 5);
  const languages = new Set<string>();
  for (const locale of ["zh","en","ja"] as const) runWithLocale(locale, () => withPageText(locale, [], () => {
    const words = [uiText.text("workbench.assistant-process.child.started"), uiText.text("workbench.assistant-process.child.completed"),
      uiText.text("workbench.assistant-process.child.failed"), uiText.text("workbench.assistant-process.child.cancelled"),
      uiText.text("workbench.assistant-process.child.unknown")];
    languages.add(words.join(" "));
    assert.equal(new Set(words).size, 5);
    assert.deepEqual(shown.map(item => panel.activityLine(item)), words.map(word => word + " reviewer"));
    const diag = roundDiagnostics(
      { work_id: "w-1", title: "Review", session_id: "s-1", scope: { project_id: null } } as never,
      { run_id: "r-1", started_at: "2026-12-13T00:00:00.000Z", materials: [] } as never,
      { phase: "failed", ended_at: "2026-12-13T00:00:01.000Z", stop_reason: null, activity } as never,
    );
    assert.deepEqual(diag.failures.map(failure => failure.summary), words.slice(2));
  }));
  assert.equal(languages.size, 3);
});

function played(events: PrologueEvent[]) {
  const state = emptyPrologueStreamState();
  for (const event of events) applyRunEvent(state, event, "2026-10-10T00:00:00.000Z");
  return presentActivity(state.activity);
}

test("activity failure reasons follow recorded codes and facts, never lookalike prose", () => {
  const misleading = "This effect is denied; 已对助理关闭; actions.outcome_unknown; TOOL_INTERRUPTED; 拒绝";
  const [plain] = played([{ type: "tool-call", call: { id: "plain", name: "change-capability" } },
    { type: "tool-result", callId: "plain", name: "change-capability", outcome: "failed", text: misleading }]);
  assert.equal(plain?.state, "failed");
  assert.equal(plain?.reason, undefined);
  const [interrupted] = played([{ type: "tool-call", call: { id: "stopped", name: "write" } },
    { type: "tool-result", callId: "stopped", name: "write", outcome: "failed", errorCode: "TOOL_INTERRUPTED", text: "different wording" }]);
  assert.equal(interrupted?.reason, "interrupted");
  const [uncertain] = played([{ type: "tool-call", call: { id: "unknown", name: "change-capability" } },
    { type: "tool-result", callId: "unknown", name: "change-capability", outcome: "failed", errorCode: "EFFECT_RECONCILE_REQUIRED", text: "different wording" }]);
  assert.equal(uncertain?.state, "unknown");
  assert.equal(uncertain?.reason, undefined);
});

// Business receipt semantics are projected after the same production tool event pipeline, not inferred from returned transport.
function memoryReceipt(name: string, text: string, outcome: "returned" | "failed" = "returned") {
  return played([{ type: "tool-call", call: { id: "memory-result", name, input: {} } },
    { type: "tool-result", callId: "memory-result", name, text, outcome }])[0]!;
}

test("Memory candidate and false/true receipts retain their distinct business result", () => {
  const pending = memoryReceipt("remember", JSON.stringify({ memory_id: "", candidate_id: "candidate", applies: "本项目" }));
  assert.deepEqual([pending.verb, pending.target, pending.state, pending.detail], ["memory-suggest", "", "completed", undefined]);
  const untouched = memoryReceipt("forget-memory", JSON.stringify({ forgotten: false }));
  assert.equal(untouched.state, "failed"); assert.match(untouched.detail ?? "", /未停用/);
  assert.equal(untouched.reason, undefined, "false does not by itself prove why the item is unavailable");
  const disabled = memoryReceipt("forget-memory", JSON.stringify({ forgotten: true }));
  assert.deepEqual([disabled.verb, disabled.state, disabled.detail], ["memory-forget", "completed", undefined]);
  // Decision 61: an erase that found nothing says so; one that erased reads as done; anything else is not taken for done.
  const notErased = memoryReceipt("erase-from-memory", JSON.stringify({ erased: false }));
  assert.equal(notErased.state, "failed"); assert.match(notErased.detail ?? "", /未清除/);
  const erasedOne = memoryReceipt("erase-from-memory", JSON.stringify({ erased: true, memory_id: "m-new", text: "门禁密码 ••••" }));
  assert.deepEqual([erasedOne.verb, erasedOne.state, erasedOne.detail], ["memory-erase", "completed", undefined]);
  assert.equal(memoryReceipt("erase-from-memory", JSON.stringify({})).state, "unknown");
  const emptyApplies = memoryReceipt("remember", JSON.stringify({ memory_id: "memory", applies: "" }));
  assert.deepEqual([emptyApplies.verb, emptyApplies.state], ["memory-keep", "completed"], "the existing contract permits an empty applies string");
});

test("Memory exceptions and missing, truncated or incomplete receipts never become a successful change", () => {
  const failed = memoryReceipt("forget-memory", "memory.forbidden: current access is withdrawn", "failed");
  assert.equal(failed.state, "failed");
  const absent = presentActivity([{ call_id: "missing", name: "remember", target: "", state: "completed", summary: "", at: null }])[0]!;
  assert.equal(absent.state, "unknown");
  for (const text of ["not JSON", JSON.stringify({ forgotten: "true" }), JSON.stringify({}),
    JSON.stringify({ forgotten: true, note: "x".repeat(17_000) })]) {
    assert.equal(memoryReceipt("forget-memory", text).state, "unknown", "invalid or clipped output cannot authorize a success label");
  }
  assert.equal(memoryReceipt("remember", JSON.stringify({ memory_id: "memory" })).state, "unknown", "an incomplete saved-memory receipt is unknown");
});

test("a successful desktop action reads as operating an app, and the same browser receipt stays a web action", () => {
  const desktop = played([
    { type: "tool-call", call: { id: "list", name: "surface-list", input: {} } },
    { type: "tool-result", callId: "list", name: "surface-list", outcome: "returned", text: "desk-1 — desktop, open\nbrowser-1 — browser, open", meta: { desktopSurfaceIds: ["desk-1"] } },
    { type: "tool-call", call: { id: "look", name: "surface-observe", input: { target: "desk-1", kind: "accessibility-tree" } } },
    { type: "tool-result", callId: "look", name: "surface-observe", outcome: "returned", text: "observation obs-desk (accessibility-tree)\napp: TextEdit", meta: { observationId: "obs-desk" } },
    { type: "tool-call", call: { id: "act", name: "surface-act", input: { observation: "obs-desk", do: "pointer" } } },
    { type: "tool-result", callId: "act", name: "surface-act", outcome: "returned", text: "committed; 1 action(s) performed" },
  ]);
  const act = desktop.find(item => item.call_id === "act");
  assert.equal(act?.verb, "computer-act");
  assert.equal(act?.target, "");
  const browser = played([
    { type: "tool-call", call: { id: "list", name: "surface-list", input: {} } },
    { type: "tool-result", callId: "list", name: "surface-list", outcome: "returned", text: "browser-1 — browser, open" },
    { type: "tool-call", call: { id: "look", name: "surface-observe", input: { target: "browser-1", kind: "accessibility-tree" } } },
    { type: "tool-result", callId: "look", name: "surface-observe", outcome: "returned", text: "observation obs-web (accessibility-tree)" },
    { type: "tool-call", call: { id: "act", name: "surface-act", input: { observation: "obs-web", do: "pointer" } } },
    { type: "tool-result", callId: "act", name: "surface-act", outcome: "returned", text: "committed; 1 action(s) performed" },
  ]);
  assert.equal(browser.find(item => item.call_id === "act")?.verb, "browser-act");
  // Each verb is written whole in its three forms (as said, under way, done; specs/visual-ui-experience slice 67).
  const process = assistantModule("process", { t: { text: (key: string) => key } });
  for (const verb of ["computer-act", "browser-act"]) {
    for (const [state, form] of [["started", "started"], ["completed", "completed"], ["failed", "bare"]]) {
      assert.ok(process.activityLine({ verb, state }).toLowerCase().includes(`workbench.assistant-process.${verb}.${form}`));
    }
  }
});

// User 2026-10-23 ⑤: a refused step carries what sort of failure it was and which fields broke which rule, never values.
// Decision 90: the sort comes from the code the Host stored under the call id when it refused, never from searching its words.
function refusedStep(text: string, errorCode = "HOST_RESPONSE_INVALID", name = "change-reversible", recorded?: ToolFailureRecords[string], deniedBy?: "person" | "policy") {
  const state = emptyPrologueStreamState();
  for (const event of [{ type: "tool-call", call: { id: "c", name, input: {} } },
    { type: "tool-result", callId: "c", name, text, outcome: "failed", errorCode, deniedBy }] as PrologueEvent[]) applyRunEvent(state, event, "2026-10-10T00:00:00.000Z");
  applyToolFailures(state.activity, recorded ? { c: recorded } : {});
  return presentActivity(state.activity)[0]!;
}
const hostRefused = (code: string, words: string) => refusedStep(`HOST_RESPONSE_INVALID: ${code}: ${words}`, "HOST_RESPONSE_INVALID", "change-reversible", { code });

test("a refused step is classified from the code recorded with it, with the fields a contract refusal named", () => {
  // The validator's own words still arrive in the runtime's text; the fields are read from the record the Host stored, never from these.
  const blocked = 'EFFECT_NOT_AUTHORIZED: Hook "molis-action-gateway-pages" blocked "change-reversible": actions.input_invalid: Action input failed validation: / additionalProperties, /title type. Nothing was executed.';
  const fields = [{ path: "/", rule: "additionalProperties" }, { path: "/title", rule: "type" }];
  const hookBlocked = refusedStep(blocked, "EFFECT_NOT_AUTHORIZED", "change-reversible", { code: "actions.input_invalid", fields });
  assert.deepEqual([hookBlocked.error_code, hookBlocked.reason, hookBlocked.failure], ["actions.input_invalid", undefined, { kind: "invalid", fields }],
    "an input the Host's check refused before anyone was asked is a plain failure the round can correct, not a permission problem");
  assert.equal(hookBlocked.detail?.includes("Hook"), true, "the text itself is kept for the fold");
  assert.deepEqual(refusedStep(blocked, "EFFECT_NOT_AUTHORIZED", "change-reversible", { code: "actions.input_invalid" }).failure, { kind: "invalid" },
    "with no fields recorded, none are read out of the words");
  assert.deepEqual(hostRefused("actions.forbidden", "不能这样做").failure, { kind: "forbidden" });
  assert.deepEqual(refusedStep("TOOL_ARGUMENTS_INVALID: 输入不符合能力合同。The input must be a JSON value matching this schema: {\"type\":\"object\"}", "TOOL_ARGUMENTS_INVALID").failure, { kind: "invalid" });
  const owners = hostRefused("todo.item_locked", "这条待办正被别人改");
  assert.equal(owners.failure, undefined, "an owner's own code is shown as its text");
  assert.equal(owners.error_code, "todo.item_locked", "and still kept, for a page that knows it");
  // Written like a platform code, but somewhere else in the words: an owner's message that mentions one is not that refusal.
  const mentioned = refusedStep("HOST_RESPONSE_INVALID: 读不到：上一步报过 actions.forbidden，这次是另一个原因");
  assert.deepEqual([mentioned.error_code, mentioned.failure], ["HOST_RESPONSE_INVALID", undefined]);
  // Even in the exact shape the Host writes, words with no stored code are not read back for one.
  const unrecorded = refusedStep("HOST_RESPONSE_INVALID: actions.forbidden: 不能这样做");
  assert.deepEqual([unrecorded.error_code, unrecorded.failure], ["HOST_RESPONSE_INVALID", undefined]);
});

test("CUI-25: a browser action the person declined reads as declined, though its tool returned; another tool that returned stays done", () => {
  const read = (name: string) => {
    const state = emptyPrologueStreamState();
    for (const event of [{ type: "tool-call", call: { id: "c", name, input: {} } },
      { type: "tool-result", callId: "c", name, text: "denied; 0 action(s) performed\nThis effect is denied; the decision was \"rule-ask\"", outcome: "returned" }] as PrologueEvent[]) applyRunEvent(state, event, "2026-12-22T00:00:00.000Z");
    applyToolFailures(state.activity, { c: { reason: "declined" } });
    return { step: state.activity[0]!, shown: presentActivity(state.activity)[0] };
  };
  const { step, shown } = read("surface-act");
  assert.deepEqual([step.state, step.ended_by, step.output], ["failed", "person-declined", ""]);
  assert.deepEqual([shown?.verb, shown?.state, shown?.reason, shown?.detail], ["browser-act", "failed", "declined", undefined]);
  assert.equal(read("read-capability").step.state, "completed");
});

test("a provider's error kind survives unrelated wording or no output and never attaches to an ambiguous id", () => {
  const state = emptyPrologueStreamState();
  const step = { call_id: "first", name: "read-capability", target: "item.reader", state: "failed" as const,
    output: "actions.forbidden: wrong suggestion", summary: "", at: null };
  const duplicate = { ...step, call_id: "duplicate" };
  state.activity.push(step, { ...step, call_id: "second", output: "" }, duplicate, { ...duplicate, state: "completed" });
  applyToolFailures(state.activity, { first: { code: "plugin.unreachable", kind: "not_found" },
    second: { kind: "forbidden" }, duplicate: { kind: "invalid" } });
  assert.deepEqual(presentActivity(state.activity).map(item => item.failure?.kind), ["not_found", "forbidden", undefined, undefined]);
  assert.equal(state.activity[0]!.output, step.output);
});

test("why a step did not happen comes from how it ended and its code, never from its words", () => {
  // The person declined it on its confirmation: the runtime says who refused in a field, and the same words without it decide nothing.
  const sentence = "EFFECT_NOT_AUTHORIZED: Nothing was executed. The person declined this action. It was their own decision, not a policy or sandbox limit.";
  assert.equal(refusedStep(sentence, "EFFECT_NOT_AUTHORIZED", "write", undefined, "person").reason, "declined");
  assert.equal(refusedStep(sentence, "EFFECT_NOT_AUTHORIZED", "write", undefined, "policy").reason, "not-authorized");
  // Switched off for the Assistant by the time it would run: the Host's code, in whatever language its words are.
  assert.equal(hostRefused("assistant.action_revoked", "This capability was switched off for the Assistant").reason, "unavailable");
  assert.equal(hostRefused("actions.unavailable", "That capability is not offered here any more; nothing ran.").reason, "unavailable");
  assert.equal(hostRefused("actions.outcome_unknown", "已发出但没有结束").state, "unknown", "sent and not finished is neither done nor a failure");
  assert.equal(refusedStep("EFFECT_NOT_AUTHORIZED: Policy blocked \"write\". Nothing was run.", "EFFECT_NOT_AUTHORIZED", "write").reason, "not-authorized");
  // Written like a reason, but the code says otherwise: words never decide it.
  for (const words of ["用户拒绝了这个文件名，换一个再试", "rejected by the server: declined to overwrite", "已对助理关闭的那项不是这一项", "等待批准时这一轮结束，没有执行"]) {
    const step = hostRefused("actions.input_invalid", words);
    assert.equal(step.reason, undefined, words);
    assert.equal(step.failure?.kind, "invalid", words);
  }
  // A summary that happens to say 拒绝 is not a decline either.
  assert.equal(presentActivity([{ call_id: "s", name: "change-capability", target: "", state: "failed", summary: "change-capability · 拒绝", at: null }])[0]!.reason, undefined);
});

test("a professional Agent's own steps read as file and command work, never as business capabilities", () => {
  assert.deepEqual(presentActivity([
    { call_id: "a", name: "list", target: ".", state: "completed", summary: "list", at: null },
    { call_id: "b", name: "edit", target: "calc.js", state: "completed", summary: "edit", at: null },
    { call_id: "c", name: "run-command", target: "npm test", state: "started", summary: "run-command", at: null },
  ]), [
    { call_id: "a", verb: "file-list", target: ".", state: "completed" },
    { call_id: "b", verb: "file-change", target: "calc.js", state: "completed" },
    { call_id: "c", verb: "command", target: "npm test", state: "started" },
  ]);
  // Stopped while an edit waited for approval: the one never closed has no recorded outcome; the cancelled one did not run.
  assert.deepEqual(presentActivity([
    { call_id: "d", name: "write", target: "calc.js", state: "started", summary: "write", at: null },
    { call_id: "e", name: "write", target: "README.md", state: "failed", summary: "write · TOOL_INTERRUPTED", output: "TOOL_INTERRUPTED: this run was cancelled before the tool ran.", error_code: "TOOL_INTERRUPTED", at: null },
  ], true), [
    { call_id: "d", verb: "file-change", target: "calc.js", state: "unknown" },
    { call_id: "e", verb: "file-change", target: "README.md", state: "failed", reason: "interrupted", detail: "this run was cancelled before the tool ran.", error_code: "TOOL_INTERRUPTED" },
  ]);
});

// BL-100: a write still waiting for an approval when the round ended was never dispatched, so it reads as not executed.
test("a call whose approval never came when the round ended reads as not executed", () => {
  assert.deepEqual(presentActivity([
    { call_id: "c", name: "edit", target: "report.md", state: "failed", summary: "edit", ended_by: "round-ended", at: null },
  ], true), [
    { call_id: "c", verb: "file-change", target: "report.md", state: "failed", reason: "interrupted" },
  ]);
});

// FSS-36/39: the prior complete forms, independently retained from the original step copy, cover every existing verb.
const STEP_WORDS = [
  ["lookup", ["查找能力", "正在查找能力", "已查找能力"], ["look up capabilities", "Looking up capabilities", "Looked up capabilities"]],
  ["read", ["读取", "正在读取", "已读取"], ["read", "Reading", "Read"]],
  ["change", ["修改", "正在修改", "已修改"], ["change", "Changing", "Edited"]],
  ["suggest", ["准备操作卡", "正在准备操作卡", "已准备操作卡"], ["prepare an action card", "Preparing an action card", "Prepared an action card"]],
  ["ask", ["向你提问", "正在向你提问", "已向你提问"], ["ask you", "Asking you", "Asked you"]],
  ["lookup-tools", ["查找工具", "正在查找工具", "已查找工具"], ["look up tools", "Looking up tools", "Looked up tools"]],
  ["delegate", ["委托子任务", "正在委托子任务", "已委托子任务"], ["delegate a sub-task", "Delegating a sub-task", "Delegated a sub-task"]],
  ["delegate-check", ["查看子任务", "正在查看子任务", "已查看子任务"], ["check sub-tasks", "Checking sub-tasks", "Checked sub-tasks"]],
  ["delegate-follow-up", ["请子任务修改", "正在请子任务修改", "已请子任务修改"], ["request a revision from a sub-task", "Requesting a revision from a sub-task", "Requested a revision from a sub-task"]],
  ["delegate-stop", ["停止子任务", "正在停止子任务", "已停止子任务"], ["stop a sub-task", "Stopping a sub-task", "Stopped a sub-task"]],
  ["memory-keep", ["记下你的要求", "正在记下你的要求", "已记下你的要求"], ["remember your request", "Saving your request to memory", "Remembered your request"]],
  ["memory-list", ["查看记忆", "正在查看记忆", "已查看记忆"], ["look at memories", "Looking at memories", "Looked at memories"]],
  // Memory V0 (#2020): forgetting from a round switches the memory off, and a suggestion stays a candidate until the person accepts it.
  ["memory-forget", ["停用一条记忆", "正在停用一条记忆", "已停用一条记忆"], ["switch off a memory", "Switching off a memory", "Switched off a memory"]],
  ["memory-suggest", ["建议保存记忆", "正在提交记忆建议", "已提交记忆建议，等待确认"], ["suggest a memory", "Suggesting a memory", "Suggested a memory for your review"]],
  ["file-read", ["读取文件", "正在读取文件", "已读取文件"], ["read", "Reading", "Read"]],
  ["file-list", ["查看文件夹", "正在查看文件夹", "已查看文件夹"], ["list", "Listing", "Listed"]],
  ["file-search", ["搜索文件", "正在搜索文件", "已搜索文件"], ["search files", "Searching files", "Searched files"]],
  ["file-change", ["修改文件", "正在修改文件", "已修改文件"], ["edit", "Editing", "Edited"]],
  ["command", ["运行命令", "正在运行命令", "已运行命令"], ["run", "Running", "Ran"]],
  ["command-output", ["查看命令输出", "正在查看命令输出", "已查看命令输出"], ["check command output", "Checking command output", "Checked command output"]],
  ["compact", ["概括早期对话", "正在概括早期对话…", "已概括早期对话"], ["summarize earlier messages", "Summarizing earlier messages…", "Summarized earlier messages"]],
  ["browser-list", ["检查侧栏浏览器", "正在检查侧栏浏览器", "已检查侧栏浏览器"], ["check the side panel browser", "Checking the side panel browser", "Checked the side panel browser"]],
  ["browser-look", ["查看网页", "正在查看网页", "已查看网页"], ["look at the page", "Looking at the page", "Looked at the page"]],
  ["browser-act", ["操作网页", "正在操作网页", "已操作网页"], ["interact with the page", "Interacting with the page", "Interacted with the page"]],
  ["computer-list", ["检查可用桌面", "正在检查可用桌面", "已检查可用桌面"], ["check available desktops", "Checking available desktops", "Checked available desktops"]],
  ["computer-look", ["查看应用窗口", "正在查看应用窗口", "已查看应用窗口"], ["look at the app’s window", "Looking at the app’s window", "Looked at the app’s window"]],
  ["computer-act", ["操作应用", "正在操作应用", "已操作应用"], ["interact with the app", "Interacting with the app", "Interacted with the app"]],
  ["approval", ["送交确认", "正在送交确认", "已送交确认"], ["present for review", "Presenting for review", "Presented for review"]],
] as const;

test("FSS-36 FSS-39: each Assistant verb keeps its bare, started and completed meaning in both languages", () => {
  const process = assistantModule("process", { t: uiText }) as { activityLine(item: object): string };
  for (const locale of ["zh", "en"] as const) withPageText(locale, [], () => {
    for (const [verb, zh, en] of STEP_WORDS) {
      const words = locale === "zh" ? zh : en, target = "原文 <x> & ‘read’";
      const suffix = (verb === "ask" ? (locale === "zh" ? "：" : ": ") : " ") + target;
      assert.equal(process.activityLine({ verb, target, state: "started" }), words[1] + suffix, verb + ":started:" + locale);
      assert.equal(process.activityLine({ verb, target, state: "completed" }), words[2] + suffix, verb + ":completed:" + locale);
      assert.equal(process.activityLine({ verb, target, state: "failed", reason: "not-authorized" }),
        words[0].charAt(0).toUpperCase() + words[0].slice(1) + suffix + " — " + (locale === "zh" ? "未获授权，未执行" : "not authorized; did not run"), verb + ":bare:" + locale);
    }
    // A step without a verb of its own reads as a generic step, never as its raw tool name (27 audit ③ A1).
    assert.equal(process.activityLine({ verb: "external-tool", target: "原文", state: "unknown" }),
      (locale === "zh" ? "执行步骤 原文 — 结果未确认" : "Take a step 原文 — Outcome unconfirmed"));
  });
});

const UI_TEXT = Symbol.for("molis.work.ui-text.v1");
/** One ended round read the way the conversation draws it: the line before the answer and what stands under it. */
function readRound(activity: AssistantActivity[], more: { asked?: Map<string, string>; dismissed?: boolean; cards?: number; goesOn?: boolean; made?: AssistantRoundResult[]; objects?: AssistantWorkObject[]; checks?: AgentRoundChecks; folder?: string } = {}): { process: string; after: string; originalReply?: string } {
  const page = Object.defineProperty({ t: uiText, format }, UI_TEXT, { get: () => Reflect.get(globalThis, UI_TEXT) });
  const { drawRound } = assistantModule("reading", page);
  const round = { run_id: "r-1", phase: "completed", started_at: "2026-12-13T00:00:00.000Z", ended_at: "2026-12-13T00:00:04.000Z", turns: [], activity, materials: [], awaiting_input: [], made: more.made, ...(more.folder ? { folder: { workspace_id: "w", name: more.folder, access: "read_write" } } : {}), ...presentChecks(more.checks) };
  return drawRound(round, activity, { objects: more.objects ?? [], surface: () => "", glyph: () => "file", asked: more.asked ?? new Map(), undone: () => 0, goesOn: () => more.goesOn === true, reports: new Map(), dismissedAiRead: new Set(more.dismissed ? ["r-1"] : []), askedByCard: () => more.cards ?? 0 });
}

test("a round in a folder says which of the person's checks stopped a step and why, and what did not pass or was not looked at (115-3)", () => {
  const ran = (state: AgentCheckRun["state"], more: Partial<AgentCheckRun> = {}): AgentCheckRun => ({ run_id: `k-${state}`, check_id: state, display_name: "类型检查", when: "after-changes", origin: "own", files: [], state, at: "2026-12-13T00:00:01.000Z", ...more });
  const guard = (state: AgentCheckRun["state"], call_id: string, more: Partial<AgentCheckRun> = {}) => ran(state, { run_id: call_id, check_id: "guard", display_name: "守卫", when: "before-step", call_id, ...more });
  const wrote = (call_id: string, state: "completed" | "failed") => ({ call_id, name: "write", activity_kind: agentToolActivityKind("write"), target: `${call_id}.yml`, state, summary: "", at: null, sequence: 1 }) as const;
  withPageText("zh", [], () => {
    const read = (steps: Parameters<typeof presentActivity>[0], checks: AgentRoundChecks) => { const { process, after } = readRound(presentActivity(steps, true, undefined, checks), { checks }); return (process + after).replace(/<[^>]+>/g, " ").replace(/\s+/g, " "); };
    assert.match(read([wrote("a", "failed")], { runs: [guard("stopped-step", "a", { output: "走评审\n再写" })] }), /已被「守卫」阻止：走评审/);
    assert.match(read([wrote("a", "failed")], { runs: [guard("not-run", "a", { reason: "program-missing" })] }), /「守卫」未能运行，已暂停于此步骤：找不到需要运行的程序/);
    const said = read([wrote("a", "completed")], { runs: [ran("failed", { exit_code: 2, output: "<bad>" }), guard("failed", "a", { exit_code: 1 })], unseen: 2 });
    for (const words of [/「类型检查」未通过/, /退出码 2/, /&lt;bad&gt;/, /「守卫」运行出错，未阻断后续步骤/, /仓库中的 2 项检查未运行/]) assert.match(said, words);
    assert.match(read([wrote("a", "completed"), wrote("b", "completed")], { runs: [guard("failed", "a"), guard("passed", "b")] }), /「守卫」运行出错，未阻断后续步骤/, "what it let by went by, whatever it judged of the next step");
    assert.match(read([wrote("a", "completed")], { runs: [ran("passed")], blind: "background" }), /命令修改的文件未检查 由后台命令修改，之后未再检查/);
    assert.doesNotMatch(read([wrote("a", "completed")], { runs: [ran("passed")] }), /类型检查/, "nothing amiss, nothing to say");
    // What the AI says of a check of the person's, or of a file kept from it, stays open; a step that failed by itself still comes before its words.
    const folded = (step: Parameters<typeof presentActivity>[0][number], checks: AgentRoundChecks) => readRound(presentActivity([step], true, undefined, checks), { checks }).originalReply !== undefined;
    assert.deepEqual([folded(wrote("a", "completed"), { runs: [ran("failed", { exit_code: 2 })] }), folded(wrote("a", "failed"), { runs: [guard("stopped-step", "a")] }), folded({ ...wrote("a", "failed"), error_code: "ROOT_PATH_PROTECTED" }, { runs: [] }),
      folded(wrote("a", "failed"), { runs: [] }), folded(wrote("a", "failed"), { runs: [guard("not-run", "a", { reason: "turned-off" })] })], [false, false, false, true, true]);
  });
});

test("the files a round wrote in its folder are one row under the answer, each named once, and what was done to them opens there", () => {
  const wrote = (call_id: string, target: string, state: "completed" | "failed" = "completed") => ({ call_id, name: "write", activity_kind: agentToolActivityKind("write"), target, state, summary: "", at: null, sequence: 1 }) as const;
  withPageText("zh", [], () => {
    const after = (steps: Parameters<typeof presentActivity>[0], folder?: string) => readRound(presentActivity(steps, true), folder ? { folder } : {}).after, plain = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const two = after([wrote("1", "src/signup.js"), wrote("2", "src/limits.js"), wrote("3", "src/signup.js"), wrote("4", "src/refused.js", "failed")], "网站");
    assert.match(plain(two), /已更新 signup\.js、limits\.js 网站 查看改动/);
    assert.ok(two.includes("files:r-1@3"), "opened again after another write, it is read again");
    assert.match(plain(after(["a", "b", "c", "d"].map(name => wrote(name, `src/${name}.js`)), "网站")), /a\.js、b\.js、c\.js 等 4 个文件/);
    assert.match(plain(after([wrote("1", "src/index.ts"), wrote("2", "test/index.ts"), wrote("3", "./src/index.ts")], "网站")), /已更新 src\/index\.ts、test\/index\.ts 网站/, "two of one name, and one file written two ways");
    assert.doesNotMatch(after([wrote("1", "src/signup.js")]), /查看改动/, "a round that had no folder of its own has nothing to read them from");
  });
});

test("what a round did to its files is read from the writes that were made: those in a row are one, what somebody else did in between is not the round's, and a record that cannot be read is no empty one", async () => {
  const edit = (review_id: string, target_path: string, before_text: string | null, after_text: string, more: object = {}) => ({ review_id, run: { session_id: "s", run_id: "r" }, document: { kind: "text-edit", target_path, exists: before_text !== null, before_text, after_text }, ...more });
  const rows = [edit("1", "a.js", null, "1"), edit("2", "a.js", "1", "2"), edit("3", "a.js", "theirs", "3"), edit("4", "b.js", "b", "c"), edit("5", "c.js", "x", "y"), edit("6", "d.js", "x", "y", { run: { session_id: "s", run_id: "earlier" } })];
  const host = { reviews: { refresh: async () => {}, list: () => rows, receipt: (id: string) => ({ effect_settled: id !== "5" }) } }, work = { session_id: "s", scope: { project_id: "p" } };
  assert.deepEqual((await readRoundFiles(host as never, work as never, "r")).changes, [{ name: "a.js", before: "", after: "2" }, { name: "a.js", before: "theirs", after: "3" }, { name: "b.js", before: "b", after: "c" }]);
  await assert.rejects(readRoundFiles({ reviews: { ...host.reviews, refresh: async () => { throw new Error("unreadable"); } } } as never, work as never, "r"), /unreadable/);
});

test("CUI-26: checking a command or a window is not another execution or a desktop action", () => {
  for (const locale of ["zh", "en", "ja"] as const) withPageText(locale, [], () => {
    const line = (...names: string[]) => readRound(presentActivity(names.map((name, sequence) => ({
      call_id: String(sequence), sequence, name, state: "completed", summary: "", target: "", at: null,
    })))).process.toLowerCase();
    const ran = (n: number) => uiText.text("workbench.assistant-reading.tally-commands", { n }).toLowerCase();
    const read = line("command-output", "await-commands");
    assert.ok(read.includes(uiText.text("workbench.assistant-reading.tally-output").toLowerCase()), read);
    assert.ok(read.includes(uiText.text("workbench.assistant-reading.tally-wait").toLowerCase()), read);
    assert.ok(!read.includes(ran(2)), read);
    const background = line("start-command", "command-output");
    assert.ok(background.includes(uiText.text("workbench.assistant-reading.tally-started", { n: 1 }).toLowerCase()), background);
    assert.ok(!background.includes(ran(1)), background);
    const mixed = line("run-command", "command-output", "await-commands", "command-output");
    assert.ok(mixed.includes(ran(1)) && !mixed.includes(ran(4)), mixed);
    assert.ok(line("run-command", "run-command").includes(ran(2)));
    const denied = presentActivity([{ call_id: "no", name: "run-command", target: "build", state: "failed", error_code: "EFFECT_NOT_AUTHORIZED", summary: "", at: null }]);
    assert.ok(!readRound(denied).process.toLowerCase().includes(ran(1)));
    assert.ok(readRound(denied).after.includes(uiText.text("workbench.assistant-process.not-authorized-nothing-done")));
    for (const surface of [undefined, "desktop"] as const) {
      const seen = (name: string) => readRound(presentActivity([{ call_id: "view", name, target: "", state: "completed", summary: "", at: null, surface }])).process.toLowerCase();
      const acted = uiText.text(surface ? "workbench.assistant-reading.tally-computer" : "workbench.assistant-reading.tally-browser").toLowerCase();
      assert.ok(seen("surface-act").includes(acted));
      const observed = seen("surface-observe"), listed = seen("surface-list");
      assert.ok(observed.includes(uiText.text(surface ? "workbench.assistant-reading.tally-window" : "workbench.assistant-reading.tally-page").toLowerCase()));
      assert.ok(listed.includes(uiText.text(surface ? "workbench.assistant-reading.tally-desktop-list" : "workbench.assistant-reading.tally-browser-list").toLowerCase()));
      assert.ok(!observed.includes(acted) && !listed.includes(acted));
    }
  });
});

test("starting and stopping a background command keep an unresolved effect visible outside the process line", () => {
  for (const name of ["start-command", "command-stop"]) withPageText("zh", [], () => {
    const step = { call_id: "run", name, target: "build", state: "started" as const, summary: "", at: null };
    const ended = readRound(presentActivity([step], true));
    assert.ok(ended.after.includes("build") && ended.after.includes("data-check-step"), name);
    assert.equal(readRound(presentActivity([{ ...step, state: "completed" }])).after, "");
  });
});

test("the sentence that says what became of a write offers 「接着做」, and only while there is something to go on from", () => withPageText("zh", [], () => {
  const step = (settled?: "completed" | "failed"): AssistantActivity => ({ call_id: "a", verb: "change", target: "desk.send", title: "寄信", capability_id: "desk.send", state: "unknown", sequence: 1, ...(settled ? { settled } : {}) });
  const offers = (activity: AssistantActivity, goesOn: boolean) => readRound([activity], { goesOn }).after.match(/data-word-go-on/gu)?.length ?? 0;
  assert.deepEqual([offers(step("completed"), true), offers(step("failed"), true), offers(step("completed"), false), offers(step(), true)], [1, 1, 0, 0]);
}));

test("a write whose outcome nobody knows is asked about once: by its card, or by its round where it has none", () => withPageText("zh", [], () => {
  const step = (call_id: string): AssistantActivity => ({ call_id, verb: "change", target: "desk.send", title: "寄信", capability_id: "desk.send", state: "unknown", sequence: 1 });
  const bar = (activity: AssistantActivity[], cards?: number) => readRound(activity, { ...(cards === undefined ? {} : { cards }) }).after.match(/结果还未确认/gu)?.length ?? 0;
  assert.deepEqual([bar([step("a")]), bar([step("a")], 1), bar([step("a"), step("b")], 1)], [1, 0, 2], "one that no card speaks of is still asked about here");
  assert.match(readRound([{ ...step("a"), settled: "completed" }], { cards: 1 }).after, /已完成，无需重做/, "an answer stays");
}));

test("CUI-27: an earlier answer warns that its document changed even when the later edit belongs to this work", () => {
  for (const locale of ["zh", "en", "ja"] as const) withPageText(locale, [], () => {
    const subject = { kind: "note", id: "n1" };
    const result = (revision: string | null, current: string | null) => {
      const object: AssistantWorkObject = { relation: "result", subject, title: "Shift notes", recorded_at: "2026-12-13T00:00:04.000Z",
        recorded_revision: "v2", current_revision: current, state: current === null ? "unavailable" : current === "v2" ? "current" : "changed" };
      const { after } = readRound([], { objects: [object], made: [{ subject, revision, change: "updated", call_ids: ["write"] }] });
      assert.ok(after.includes("Shift notes"));
      return after;
    };
    const changed = uiText.text("workbench.assistant-side-kit.changed-since");
    assert.ok(result("v1", "v2").includes(changed));
    assert.ok(!result("v2", "v2").includes(changed));
    assert.ok(result("v1", "v3").includes(changed));
    assert.ok(result("v2", "v3").includes(changed));
    assert.ok(!result(null, "v2").includes(changed));
    const lost = result("v1", null);
    assert.ok(lost.includes(uiText.text("workbench.assistant-side-kit.cannot-be-read-now")) && !lost.includes(changed));
  });
});

test("a web search refused because the free quota is used up says so in the step and links to where the search is chosen", () => {
  const code = "connector.web_search.quota_exhausted";
  const step = refusedStep(`HOST_RESPONSE_INVALID: ${code}: words for the model`, "HOST_RESPONSE_INVALID", "read-capability", { code, kind: "unavailable" });
  for (const [locale, words] of [["zh", /免费额度已用完/u], ["en", /free quota/u], ["ja", /無料枠/u]] as const) withPageText(locale, [], () => {
    const { process, after } = readRound([{ ...step, sequence: 1 }]);
    assert.match(process, words);
    assert.match(after, words, "what the person can put right is not left inside the closed line");
    assert.deepEqual([...after.matchAll(/<a [^>]*href="([^"]*)"/gu)].map(match => match[1]), ["/settings/connections"]);
  });
});

test("CUI-26: a call written in the wrong form and written again is no failure; one that was really refused still is", () => withPageText("zh", [], () => {
  const create = (call_id: string, more: Partial<AssistantActivity>): AssistantActivity => ({ call_id, verb: "change", target: "", title: "新建文档", capability_id: "pages.create", state: "completed", sequence: Number(call_id.slice(1)), ...more });
  const slip = create("c1", { state: "failed", error_code: "actions.input_invalid", failure: { kind: "invalid" } });
  assert.equal(readRound([slip, create("c2", {})]).after, "", "nothing was sent, and the next one went through");
  assert.match(readRound([slip]).after, /新建文档/, "with nothing after it, the document was not made and that is said");
  const refused = create("c1", { state: "failed", error_code: "actions.forbidden", failure: { kind: "forbidden" } });
  assert.match(readRound([refused, create("c2", {})]).after, /无权执行此操作/, "another document made later does not cover the one that was refused");
  const owners = create("c1", { state: "failed", error_code: "pages.title_taken", failure: { kind: "invalid" } });
  assert.match(readRound([owners, create("c2", {})]).after, /新建文档/, "its owner turned it down: a failure, whatever kind the owner gives it");
}));

test("CUI-26: a file edit or a command that failed and then went through is no failure; another file, another command or half a line proves nothing", () => withPageText("zh", [], () => {
  const step = (call_id: string, verb: string, target: string, state: AssistantActivity["state"]): AssistantActivity => ({ call_id, verb, target, state, sequence: Number(call_id.slice(1)) });
  for (const [verb, target] of [["file-change", "notes.md"], ["command", "pnpm test"]] as const) {
    assert.equal(readRound([step("c1", verb, target, "failed"), step("c2", verb, target, "completed")]).after, "", verb);
    assert.match(readRound([step("c1", verb, target, "failed"), step("c2", verb, "other", "completed")]).after, new RegExp(target), verb + " of something else");
    assert.match(readRound([step("c1", verb, target, "completed"), step("c2", verb, target, "failed")]).after, new RegExp(target), "it went wrong afterwards");
  }
  const long = "x".repeat(200) + "…";
  assert.match(readRound([step("c1", "command", long, "failed"), step("c2", "command", long, "completed")]).after, /x{20}/, "two long lines may differ where the record stops");
}));

test("CUI-26: what checking found is said for a command too, whose own record has nowhere to keep it", () => withPageText("zh", [], () => {
  const step: AssistantActivity = { call_id: "c1", verb: "command", target: "pnpm build", state: "unknown", sequence: 1 };
  assert.match(readRound([step]).after, /data-check-step="c1"/);
  const heard = readRound([step], { asked: new Map([["r-1:c1", "completed"]]) }).after;
  assert.match(heard, /已完成，无需重做/); assert.doesNotMatch(heard, /data-check-step/, "it is answered, not asked again");
}));

test("CUI-25: the project's own switch for reading outside conversations is offered in the open, and goes once the person passes", () => withPageText("zh", [], () => {
  const step: AssistantActivity = { call_id: "c1", verb: "read", target: "会话", state: "failed", sequence: 1, error_code: "sessions.project_ai_read_off", failure: { kind: "forbidden" } };
  const { after } = readRound([step]);
  assert.match(after, /data-sessions-open-scope="project_ai_read"/); assert.match(after, /data-ai-permit-skip="r-1"/);
  const passed = readRound([step], { dismissed: true });
  assert.equal(passed.after, ""); assert.match(passed.process, /1 项未能读取/);
}));

test("CUI-10: a directory and two same-name originals keep distinct, translated targets", () => {
  const materials = ["first", "second"].map(material_id => ({ material_id, title: "Summary", kind: "text" as const, explicit: true }));
  const catalog = (["capabilities", "readers", "methods", "roles"] as const).map(id => roundDirectory(id, "[]").material_id!);
  const ids = [...catalog, ...materials.map(item => roundMaterialId("material", item.material_id)), "unavailable", "constructor"];
  const labels = new Set<string>();
  for (const language of ["zh", "en", "ja"] as const) runWithLocale(language, () => {
    const state = runStreamState({}, { text_materials: ids.map(material_id => ({ material_id, title: "Summary" })) } as never);
    ids.forEach((id, i) => {
      const call = { id: String(i), name: "read-round-text", input: { id, offset: 0 } };
      applyRunEvent(state, { type: "tool-call", call }, null);
      assert.equal(state.activity.at(-1)?.read_material_id, undefined, "a request is not evidence of a read");
      applyRunEvent(state, { type: "tool-result", name: call.name, callId: call.id, outcome: "returned", text: "[]" }, null);
    });
    const rows = presentActivity(state.activity, false, materials);
    assert.deepEqual(rows.map(row => row.read_material_id), ids);
    const targets = rows.map(row => row.target);
    assert.equal(new Set(targets.slice(0, 6)).size, 6);
    assert.ok(targets.slice(0, 4).every(title => title && !ids.includes(title)));
    assert.deepEqual(targets.slice(6), ["", ""]);
    assert.ok(targets[4]!.includes("Summary") && targets[5]!.includes("Summary"));
    const named = (versions: (string | number)[]) => presentActivity(state.activity, false,
      materials.map((item, i) => ({ ...item, object: { kind: "note", id: item.material_id, version: versions[i] } })))
      .slice(4, 6).map(row => row.target);
    assert.deepEqual(named([1, "1"]), targets.slice(4, 6), "identical visible editions use the attachment number");
    assert.notDeepEqual(named([1, "2"]), targets.slice(4, 6), "different editions retain the version");
    labels.add(targets.join(" "));
  });
  assert.equal(labels.size, 3);
});

test("a step that read an attachment of an earlier round says which, two of one name apart, and counts each once", () => {
  const lists = [{ id: "earlier-1", title: "Lease", nth: 1 }, { id: "earlier-2", title: "Lease", nth: 2 }, { id: "earlier-3", title: "Notes" }];
  const state = runStreamState({}, { text_materials: [{ material_id: "earlier-attachments", title: "Earlier attachments", listed_texts: lists }] } as never);
  const read = (call: string, id: string, outcome: "returned" | "failed" = "returned") => {
    applyRunEvent(state, { type: "tool-call", call: { id: call, name: "read-round-text", input: { id, offset: 0 } } }, null);
    applyRunEvent(state, { type: "tool-result", name: "read-round-text", callId: call, outcome, text: "text" }, null);
  };
  read("a", "earlier-1"); read("b", "earlier-2"); read("c", "earlier-3"); read("d", "earlier-3"); read("e", "earlier-9"); read("f", "earlier-3", "failed");
  assert.deepEqual(state.activity.map(step => step.read_material_id), Array(6).fill(undefined), "none of them came with this round");
  runWithLocale("zh", () => {
    const rows = presentActivity(state.activity);
    assert.deepEqual(rows.map(row => row.target), ["Lease · 附件 1", "Lease · 附件 2", "Notes", "Notes", "", ""]);
    assert.deepEqual(rows.map(row => row.read_listed_id), ["earlier-1", "earlier-2", "earlier-3", "earlier-3", undefined, undefined]);
  });
});

test("CUI-16: concurrent same-id reads keep the material of each call in SDK receipt order", () => {
  const materials = ["old", "current"].map(material_id => ({ material_id, title: "Summary" }));
  const state = runStreamState({}, { text_materials: materials } as never);
  for (const material of materials) applyRunEvent(state, { type: "tool-call",
    call: { name: "read-round-text", id: "same", input: { id: material.material_id, offset: 0 } } }, null);
  for (const item of materials) applyRunEvent(state, { type: "tool-result", callId: "same", name: "read-round-text",
    text: item.title, outcome: "returned" }, null);
  assert.deepEqual(state.activity.map(step => step.read_material_id), ["old", "current"]);
});

test("CUI-10: a step is named by the capability it called, never by a namesake of another provider or by its id", () => {
  const state = emptyPrologueStreamState();
  const words = (title: string, provider: string) => ({ title, provider: { provider_id: provider, kind: "plugin" as const, title: provider } });
  state.capability_words = { [identityKey({ capability_id: "shared.read", provider_id: "one" })]: words("读取初稿", "甲"), [identityKey({ capability_id: "shared.read", provider_id: "two" })]: words("读取终稿", "乙") };
  for (const provider_id of ["two", "one", undefined, "removed"]) applyRunEvent(state, {
    type: "tool-call", call: { id: "same-id", name: "read-capability", input: { capability_id: "shared.read", provider_id } },
  }, null);
  nameCapabilitySteps(state);
  const rows = presentActivity(state.activity), named = [...state.activity];
  assert.deepEqual(rows.map(item => item.target), ["乙 · 读取终稿", "甲 · 读取初稿", "", ""]);
  assert.ok(rows.every(item => item.capability_id === "shared.read"));
  nameCapabilitySteps(state);
  assert.ok(state.activity.every((item, index) => item === named[index]), "a step named already is not sent to an open page again");
});

test("BL-batch27-audit-followups 3a: missing capability titles hide internal capability_id from main lines while diagnostics keep it", () => {
  const rawReadId = "notes.secret.internal_read_v2";
  const rawChangeId = "todo.internal.patch_v3";
  const rawSuggestId = "mail.draft.prepare_secret_v1";
  const knownId = "notes.weekly.read";

  const activity = [
    { call_id: "c-read", name: "read-capability", activity_kind: "capability-read" as const, target: rawReadId, state: "completed" as const, summary: "", at: null },
    { call_id: "c-change", name: "change-capability", activity_kind: "capability-change" as const, target: rawChangeId, state: "started" as const, summary: "", at: null },
    { call_id: "c-suggest", name: "suggest-action", activity_kind: "suggest" as const, target: rawSuggestId, state: "failed" as const, summary: "suggest-action · failed", error_code: "actions.unavailable", at: null },
    { call_id: "c-known", name: "read-capability", activity_kind: "capability-read" as const, target: knownId, capability: { title: "读取周报", provider: { provider_id: "notes", kind: "plugin" as const, title: "笔记" } },
      state: "completed" as const, summary: "", at: null },
  ];
  const presented = presentActivity(activity);
  assert.equal(presented[0]?.target, "");
  assert.equal(presented[0]?.capability_id, rawReadId);
  assert.equal(presented[1]?.target, "");
  assert.equal(presented[1]?.capability_id, rawChangeId);
  assert.equal(presented[2]?.target, "");
  assert.equal(presented[2]?.capability_id, rawSuggestId);
  assert.equal(presented[3]?.target, "笔记 · 读取周报");
  assert.equal(presented[3]?.capability_id, knownId);

  const diag = roundDiagnostics(
    { work_id: "w-1", title: "测试", session_id: "s-1", scope: { project_id: null } } as never,
    { run_id: "r-1", started_at: "2026-12-13T00:00:00.000Z", materials: [] } as never,
    { phase: "failed", ended_at: "2026-12-13T00:00:01.000Z", stop_reason: null, activity } as never,
  );
  assert.equal(diag.failures[0]?.target, rawSuggestId, "diagnostics keep internal capability_id on failed calls");

  for (const locale of ["zh", "en", "ja"] as const) withPageText(locale, [], () => {
    const process = assistantModule("process", { t: uiText });
    for (const item of presented) for (const id of [rawReadId, rawChangeId, rawSuggestId, knownId]) {
      assert.equal(process.activityLine(item).includes(id), false, `a step's words never carry ${id} in ${locale}`);
    }
    assert.equal(process.activityLine(presented[0]!), uiText.text("workbench.assistant-process.read.completed"));
    assert.equal(process.activityLine(presented[1]!), uiText.text("workbench.assistant-process.change.started"));
    assert.equal(process.activityLine(presented[3]!), `${uiText.text("workbench.assistant-process.read.completed")} 笔记 · 读取周报`);

    const { process: drawn, after } = readRound(presented);
    for (const id of [rawReadId, rawChangeId, rawSuggestId, knownId, "suggest-action"]) assert.equal((drawn + after).includes(id), false, `${id} is for the diagnostics page, not the conversation (${locale})`);
  });
});

test("BL-batch27-audit-followups 3b: mirrorPending failure keeps effectRef.id and raw error.message out of the conversation, whole or folded, and in diagnostics", async () => {
  let emitEvent!: (event: PrologueEvent) => void;
  const runtime = { sessions: {} } as never;
  const approvals = {
    async mirrorPending() {
      throw new Error("SQLITE_BUSY: mirror queue database is locked");
    },
  } as never;
  const store = new PrologueRunStore(runtime, () => new Date("2026-12-13T01:02:03.000Z"), approvals, { async record() {} } as never);
  const session = {
    title: "Mirror failure test",
    runs: [],
    owner: { actor_id: "person", project_id: "proj-1", plugin_id: "plug-1", install_id: "inst-1" },
  };
  store.rememberSession("session-1", session as never);
  const state = emptyPrologueStreamState();
  const record: RunRecord = {
    view: {
      ref: { session_id: "session-1", run_id: "run-1" },
      phase: "running",
      turns: [],
      activity: [],
      command_outputs: [],
      awaiting_input: [],
      ended_at: null,
      stop_reason: null,
      frozen: {
        model_id: "m",
        role_id: "r",
        execution: "act",
        character: null,
        prompts: [],
        host_tools: [],
      },
    } as never,
    state,
    control: { state: "running", subscribe: () => () => {} } as never,
    unsubscribe: () => {},
    listeners: new Set(),
  };
  store.rememberRun(session as never, record);
  const runPort: PrologueRunPort = {
    subscribe(listener) {
      emitEvent = listener;
      return () => {};
    },
  } as PrologueRunPort;
  store.follow(record, { task: "run task", started_at: "2026-12-13T01:02:00.000Z" } as never, runPort, {} as never);

  emitEvent({
    type: "awaiting-approval",
    why: "Confirm operation",
    pendingRef: { kind: "pending", id: "pending-secret-42", revision: 1 },
    effectRef: { kind: "effect", id: "effect-internal-99", revision: 1 },
  } as PrologueEvent);
  await new Promise(resolve => setImmediate(resolve));

  const rawItem = record.view.activity.find(item => item.call_id === "approval-mirror-pending-secret-42");
  assert.ok(rawItem, "mirror failure activity recorded");
  assert.equal(rawItem.target, "");
  assert.equal(rawItem.error_code, "agent.approval_mirror_failed");
  assert.equal(rawItem.summary.includes("effect-internal-99"), false);
  assert.equal(rawItem.summary.includes("SQLITE_BUSY"), false);
  assert.match(rawItem.output ?? "", /effect_id=effect-internal-99: SQLITE_BUSY: mirror queue database is locked/);

  const diag = roundDiagnostics(
    { work_id: "w-1", title: "测试", session_id: "session-1", scope: { project_id: "proj-1" } } as never,
    { run_id: "run-1", started_at: "2026-12-13T01:02:00.000Z", materials: [] } as never,
    record.view,
  );
  assert.equal(diag.failures.length, 1);
  assert.equal(diag.failures[0]?.target, "");
  assert.match(diag.failures[0]?.detail ?? "", /effect_id=effect-internal-99: SQLITE_BUSY: mirror queue database is locked/);

  const [presented] = presentActivity(record.view.activity);
  assert.ok(presented);
  assert.equal(presented.verb, "approval");
  assert.equal(presented.target, "");
  assert.equal(presented.error_code, "agent.approval_mirror_failed");

  const expectedMain: Record<"zh" | "en" | "ja", string> = {
    zh: "送交确认 — 无法显示此待审批操作，未执行",
    en: "Present for review — couldn’t display this approval request; did not run",
    ja: "確認を依頼 — この確認を表示できなかったため実行しませんでした",
  };
  for (const locale of ["zh", "en", "ja"] as const) withPageText(locale, [], () => {
    const mainLine = assistantModule("process", { t: uiText }).activityLine(presented);
    assert.equal(mainLine, expectedMain[locale]);
    const { process: drawn, after } = readRound([presented]);
    const words = (drawn + after).replace(/<[^>]*>/gu, " ");
    for (const raw of ["effect-internal-99", "pending-secret-42", "SQLITE_BUSY", "agent.approval_mirror_failed"]) assert.equal(words.includes(raw), false, `${raw} in ${locale}`);
    assert.ok(after.includes(uiText.text("workbench.assistant-process.approval-mirror-failed")), "what never reached the person is said outside the folded line, with why");
  });
});
