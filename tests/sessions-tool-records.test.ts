import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { externalTool, type ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { getSessionAdapter } from "../horizontal/sessions/dist/adapters/index.js";
import { createSessionFilesPort } from "../horizontal/sessions/dist/index.js";
import { readSessionSourceFailure, type AdapterSourceContext, type SessionCommandResult, type SessionsPorts } from "../horizontal/sessions/dist/ports.js";

// The lines below are what real installs wrote on 2026-12-31 (the versions named in the register), cut down to the fields a reader meets.
// Gemini CLI's follow its own source of v0.74.1; Qoder's follow its documentation.

const SIGNAL = AbortSignal.any([]), SINCE = { since: "1970-01-01T00:00:00.000Z" };
const lines = (...records: unknown[]) => records.map(record => JSON.stringify(record)).join("\n") + "\n";

async function withHome(run: (home: string, write: (relative: string, text: string) => Promise<string>) => Promise<void>): Promise<void> {
  const home = await mkdtemp(path.join(tmpdir(), "molis-tool-records-"));
  try {
    await run(home, async (relative, text) => {
      const file = path.join(home, relative);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text);
      return file;
    });
  } finally { await rm(home, { recursive: true, force: true }); }
}

function reader(home: string, entry_id: ExternalToolId, commands?: SessionsPorts["commands"]) {
  const tool = externalTool(entry_id), files = createSessionFilesPort(home, {}), adapter = getSessionAdapter(entry_id)!;
  const context = { tool, entry_id, location_key: "test", root: tool.data_root ? files.resolveRoot(tool.data_root).root : null, connection_id: null, ports: { files, commands } as SessionsPorts } satisfies AdapterSourceContext;
  return {
    find: () => adapter.discoverPage(context, null, SIGNAL, 0),
    said: async (id: string) => (await adapter.readHistory!(context, id, { reader: "person" }, SIGNAL)).entries.map(({ role, text, step }) => (step ? `${role} ${step.name} ${step.status}: ${text}` : `${role}: ${text}`)),
    news: (id: string, from: { cursor: string | null } | { since: string } = SINCE) => {
      if ("cursor" in from) { assert.ok(from.cursor !== null, "expected non-null cursor"); return adapter.readNews!(context, id, { cursor: from.cursor }, SIGNAL); }
      return adapter.readNews!(context, id, from, SIGNAL);
    },
  };
}

const refusal = (code: string) => (error: unknown) => error instanceof ActionError && error.code === code;

test("Qwen Code: the person's words, the steps and a subagent's record are told apart from what the program adds", async () => {
  await withHome(async (home, write) => {
    const at = (second: number) => `2026-12-31T15:37:${String(second).padStart(2, "0")}.000Z`, about = { sessionId: "q-1", cwd: "/work/demo", version: "0.35.1" };
    const file = await write(".qwen/projects/-work-demo/chats/q-1.jsonl", lines(
      { uuid: "a", ...about, timestamp: at(1), type: "user", provenance: "real_user", message: { role: "user", parts: [{ text: "please run one command" }] } },
      { uuid: "b", ...about, timestamp: at(2), type: "system", subtype: "permission_context_snapshot", message: { role: "user", parts: [{ text: "<system-reminder>rules</system-reminder>" }] } },
      { uuid: "c", ...about, timestamp: at(3), type: "assistant", message: { role: "model", parts: [{ text: "thinking aloud", thought: true }, { text: "I will run one command first." }, { functionCall: { id: "call-1", name: "run_shell_command", args: { command: "echo hi" } } }] } },
      { uuid: "d", ...about, timestamp: at(4), type: "tool_result", message: { role: "user", parts: [{ functionResponse: { id: "call-1", name: "run_shell_command", response: { output: "hi" } } }] }, toolCallResult: { status: "success" } },
      { uuid: "e", ...about, timestamp: at(5), type: "user", subtype: "mid_turn_user_message", message: { role: "user", parts: [{ text: "<context>…</context> and be brief" }] }, systemPayload: { displayText: "and be brief" } },
      { uuid: "f", ...about, timestamp: at(6), type: "user", subtype: "notification", message: { role: "user", parts: [{ text: "a background task ended" }] } },
      { uuid: "f2", ...about, timestamp: at(6), type: "user", provenance: "mod_prompt", message: { role: "user", parts: [{ text: "sent by a mod" }] } },
      { uuid: "f3", ...about, timestamp: at(6), type: "system", subtype: "at_command", systemPayload: { filesRead: ["README.md"], status: "success", userText: "look at @README.md please" } },
      { uuid: "f4", ...about, timestamp: at(7), type: "user", provenance: "real_user", message: { role: "user", parts: [{ text: "look at @README.md please" }, { text: "\n--- Content from referenced files ---" }, { text: "\nContent from README.md:\n" }, { text: "demo\n" }, { text: "\n--- End of content ---" }] } },
      { uuid: "f5", ...about, timestamp: at(7), type: "user", provenance: "real_user", message: { role: "user", parts: [{ text: "go on" }, { text: "what a hook added" }] }, systemPayload: { displayText: "go on" } },
      { uuid: "g", ...about, timestamp: at(7), type: "system", subtype: "custom_title", systemPayload: { customTitle: "One command", titleSource: "auto" } },
    ));
    await write(".qwen/projects/-work-demo/subagents/q-1/agent-explore-7f.jsonl", lines({ uuid: "s", ...about, timestamp: at(8), type: "user", isSidechain: true, agentId: "explore-7f", message: { role: "user", parts: [{ text: "look around" }] } }));
    await write(".qwen/projects/-work-demo/chats/q-1.runtime.json", "{}");
    const qwen = reader(home, "qwen-code"), { sessions } = await qwen.find();
    assert.deepEqual(sessions.map(({ native_id, title, directory, last_activity_at, forked_from_native_id, subagent }) => ({ native_id, title, directory, last_activity_at, forked_from_native_id, subagent })).sort((a, b) => a.native_id.localeCompare(b.native_id)), [
      { native_id: "agent-explore-7f", title: "look around", directory: "/work/demo", last_activity_at: at(8), forked_from_native_id: "q-1", subagent: true },
      { native_id: "q-1", title: "One command", directory: "/work/demo", last_activity_at: at(7), forked_from_native_id: null, subagent: undefined },
    ]);
    assert.deepEqual(await qwen.said("q-1"), ["you: please run one command", "tool: I will run one command first.", 'tool_step run_shell_command ok: {"command":"echo hi"}\nhi', "you: and be brief", "you: look at @README.md please", "note: [Attachment not read]", "you: go on"]);
    const first = await qwen.news("q-1");
    await appendFile(file, lines({ uuid: "h", ...about, timestamp: at(9), type: "assistant", message: { role: "model", parts: [{ text: "Done." }] } }));
    const next = await qwen.news("q-1", { cursor: first.cursor });
    assert.deepEqual([next.added.map(({ role }) => role), next.lost, next.over], [["tool"], false, null]);
  });
});

test("CodeBuddy Code: items are read as messages and steps, and what the program puts in for itself is left out", async () => {
  await withHome(async (home, write) => {
    const about = { sessionId: "cb-1", cwd: "/work/demo" }, time = Date.parse("2026-12-31T15:48:54.000Z");
    await write(".codebuddy/projects/work-demo/cb-1.jsonl", lines(
      { id: "1", timestamp: time, type: "message", role: "user", content: [{ type: "input_text", text: "please run one command" }], providerData: { agent: "cli" }, ...about },
      { timestamp: time + 1, type: "file-history-snapshot", messageId: "1", cwd: "/work/demo" },
      { type: "session-meta", id: "m", sessionId: "cb-1", timestamp: time + 2 },
      { id: "2", timestamp: time + 3, type: "message", role: "user", content: [{ type: "input_text", text: "a reminder for the model" }], providerData: { isMeta: true }, ...about },
      { id: "3", timestamp: time + 4, type: "message", role: "assistant", content: [{ type: "output_text", text: "I will run one command first." }], ...about },
      { id: "4", timestamp: time + 5, type: "function_call", callId: "call-1", name: "Bash", arguments: '{"command":"echo hi"}', ...about },
      { id: "5", timestamp: time + 6, type: "function_call_result", callId: "call-1", name: "Bash", status: "completed", output: { type: "text", text: "Stdout: hi" }, ...about },
      { id: "7", timestamp: time + 7, type: "message", role: "user", content: [{ type: "input_text", text: "<system-reminder data-role=\"tool-hint\"> Called the Read tool </system-reminder>" }, { type: "input_text", text: "\n<system-reminder data-role=\"tool-hint\">Result of calling the Read tool: demo</system-reminder>" }, { type: "input_text", text: "look at @README.md please" }], ...about },
      { id: "6", type: "topic", topic: "One command", timestamp: time + 7 },
    ));
    const codebuddy = reader(home, "codebuddy"), { sessions, skipped_count } = await codebuddy.find();
    assert.deepEqual(sessions.map(({ native_id, title, directory }) => [native_id, title, directory]), [["cb-1", "One command", "/work/demo"]]);
    assert.equal(skipped_count, 0);
    assert.deepEqual(await codebuddy.said("cb-1"), ["you: please run one command", "tool: I will run one command first.", 'tool_step Bash ok: {"command":"echo hi"}\nStdout: hi', "you: look at @README.md please"]);
    await write(".codebuddy/projects/work-demo/cb-1.jsonl", lines({ id: "1", timestamp: time, type: "turn", body: "a newer shape", ...about }));
    await assert.rejects(codebuddy.said("cb-1"), refusal("sessions.version_unreadable"));
    await assert.rejects(codebuddy.find(), (error: unknown) => readSessionSourceFailure(error)?.kind === "version_mismatch", "a format not known is said, and is no empty list");
  });
});

test("Copilot CLI: a session is its folder, its events are read, and a record of a newer format is refused and not shown empty", async () => {
  await withHome(async (home, write) => {
    const at = "2026-12-31T15:46:16.000Z", start = (version: number) => ({ type: "session.start", data: { sessionId: "cp-1", version, context: { cwd: "/work/demo" } }, id: "0", timestamp: at });
    await write(".copilot/session-state/cp-1/workspace.yaml", "id: cp-1\n");
    const file = await write(".copilot/session-state/cp-1/events.jsonl", lines(start(1),
      { type: "user.message", data: { content: "please run one command", transformedContent: "<current_datetime>…</current_datetime>\n\nplease run one command" }, timestamp: at },
      { type: "system.message", data: { role: "system", content: "You are the GitHub Copilot CLI" }, timestamp: at },
      { type: "assistant.message", data: { content: "I will run one command first.", toolRequests: [{ toolCallId: "call-1", name: "bash", arguments: { command: "echo hi" } }] }, timestamp: at },
      { type: "tool.execution_start", data: { toolCallId: "call-1", toolName: "bash" }, timestamp: at },
      { type: "tool.execution_complete", data: { toolCallId: "call-1", success: false, error: { message: "denied" } }, timestamp: at },
      { type: "user.message", data: { content: "the text of a skill", source: "skill-pdf" }, timestamp: at }, { type: "user.message", data: { content: "keep going", isAutopilotContinuation: true }, timestamp: at },
      { type: "user.message", data: { content: "a subagent's task" }, agentId: "explore-1", timestamp: at }, { type: "assistant.message", data: { content: "a subagent's answer" }, agentId: "explore-1", timestamp: at },
      { type: "user.message", data: { content: "please run one command" }, checkpoint: true, timestamp: at },
      { type: "session.shutdown", data: {}, timestamp: at }));
    await write(".copilot/session-state/cp-empty/events.jsonl", lines({ ...start(1), data: { ...start(1).data, sessionId: "cp-empty" } }));
    const copilot = reader(home, "copilot-cli");
    assert.equal((await copilot.find()).skipped_count, 0, "one nobody has spoken to hides no session");
    assert.deepEqual((await copilot.find()).sessions.map(({ native_id, title, directory }) => [native_id, title, directory]), [["cp-1", "please run one command", "/work/demo"]]);
    assert.deepEqual(await copilot.said("cp-1"), ["you: please run one command", "tool: I will run one command first.", 'tool_step bash failed: {"command":"echo hi"}\ndenied']);
    await writeFile(file, lines(start(2), { type: "user.message", data: { text: "a newer shape" }, timestamp: at }));
    await assert.rejects(copilot.said("cp-1"), refusal("sessions.version_unreadable"));
  });
});

test("Kimi Code: the journal of the main agent is the conversation, a subagent at work keeps the session's time, and a turn says when it is over", async () => {
  await withHome(async (home, write) => {
    const session = ".kimi-code/sessions/wd_demo_1/session_k1", time = Date.parse("2026-12-31T15:36:38.000Z"), user = { kind: "user" };
    const step = (event: Record<string, unknown>) => ({ type: "context.append_loop_event", agentId: "main", event, time });
    await write(`${session}/state.json`, JSON.stringify({ id: "session_k1", version: 2, cwd: "/work/demo", title: "One command", lastPrompt: "please run one command", updatedAt: time }));
    const wire = await write(`${session}/agents/main/wire.jsonl`, lines(
      { type: "metadata", protocol_version: "1.5", min_protocol_version: "1.5", created_at: time },
      { type: "turn.prompt", agentId: "main", input: [{ type: "text", text: "please run one command" }], origin: user, turnId: 0, time },
      { type: "context.append_message", agentId: "main", message: { role: "user", content: [{ type: "text", text: "please run one command" }], origin: user }, time },
      { type: "context.append_message", agentId: "main", message: { role: "user", content: [{ type: "text", text: "<system-reminder>…</system-reminder>" }], origin: { kind: "injection" } }, time },
      step({ type: "content.part", part: { type: "think", think: "hidden" } }), step({ type: "content.part", part: { type: "text", text: "I will run one command first." } }),
      step({ type: "tool.call", toolCallId: "call-1", name: "Bash", args: { command: "echo hi" } }), step({ type: "tool.result", toolCallId: "call-1", result: { output: "hi\n", isError: false } })));
    await write(".kimi-code/sessions/wd_demo_1/session_empty/state.json", JSON.stringify({ id: "session_empty", version: 2, cwd: "/work/demo" }));
    await write(".kimi-code/sessions/wd_demo_1/session_empty/agents/main/wire.jsonl", lines({ type: "metadata", protocol_version: "1.5" }));
    const kimi = reader(home, "kimi-code"), { sessions, skipped_count } = await kimi.find();
    assert.equal(skipped_count, 0, "one nobody has spoken to hides no session");
    assert.deepEqual(sessions.map(({ native_id, title, directory }) => [native_id, title, directory]), [["session_k1", "One command", "/work/demo"]]);
    assert.deepEqual(await kimi.said("session_k1"), ["you: please run one command", "tool: I will run one command first.", 'tool_step Bash ok: {"command":"echo hi"}\nhi\n']);
    const running = await kimi.news("session_k1");
    assert.equal(running.over, null, "under way or cut off: the record cannot tell, so its silence decides");
    await appendFile(wire, lines({ type: "turn.ended", agentId: "main", turnId: 0, reason: "completed", time }));
    const over = await kimi.news("session_k1", { cursor: running.cursor });
    assert.deepEqual([over.added.length, over.over], [0, true]);
    await appendFile(wire, lines({ type: "usage.record", time }));
    const after = await kimi.news("session_k1", { cursor: over.cursor });
    assert.equal(after.over, true, "what is written after a turn does not make it unknown again");
    await appendFile(wire, lines({ type: "turn.prompt", input: [{ type: "text", text: "go on" }], origin: user, turnId: 1, time }));
    assert.equal((await kimi.news("session_k1", { cursor: after.cursor })).over, null, "the next turn does");
    await write(`${session}/agents/agent-0/wire.jsonl`, lines({ type: "metadata", protocol_version: "1.5" }));
    assert.ok((await kimi.find()).sessions[0]!.last_activity_at >= sessions[0]!.last_activity_at);
    await writeFile(wire, lines({ type: "metadata", protocol_version: "2.0", min_protocol_version: "2.0" }, { type: "turn.begin", time }));
    await assert.rejects(kimi.said("session_k1"), refusal("sessions.version_unreadable"));
  });
});

test("Gemini CLI: the journal is played back by its own rules, and the project's folder comes from the file beside it", async () => {
  await withHome(async (home, write) => {
    const at = (second: number) => `2026-12-31T10:00:0${second}.000Z`, message = (id: string, second: number, type: string, content: unknown, more = {}) => ({ id, timestamp: at(second), type, content, ...more });
    const setup = message("m0", 0, "user", [{ text: "<session_context>\nThis is the Gemini CLI. We are setting up the context" }]);
    const call = { id: "call-1", name: "run_shell_command", args: { command: "echo hi" }, status: "executing", timestamp: at(3) };
    await write(".gemini/tmp/demo/.project_root", "/work/demo\n");
    const file = await write(".gemini/tmp/demo/chats/session-2026-12-31T10-00-g1.jsonl", lines(
      { sessionId: "g-1", projectHash: "h", startTime: at(0), lastUpdated: at(0), kind: "main" }, setup,
      message("m1", 1, "user", [{ text: "please run one command" }]), message("m2", 2, "gemini", "I will run one command first."),
      message("m2", 2, "gemini", "I will run one command first.", { toolCalls: [call] }), message("m2", 2, "gemini", "I will run one command first.", { toolCalls: [{ ...call, status: "success", resultDisplay: "hi" }] }),
      message("m3", 4, "user", [{ text: "never mind" }]), message("m4", 5, "gemini", "Fine."), { $rewindTo: "m3" },
      message("m2r", 5, "user", [{ functionResponse: { id: "call-1", name: "run_shell_command", response: { output: "hi" } } }]), message("w", 5, "warning", "the model was slow"),
      message("m5", 6, "user", [{ text: "explain @a.ts" }, { text: "\n--- Content from referenced files ---\nsecret" }], { displayContent: "explain @a.ts" })));
    // The same session as an older version left it, and one that was opened and never spoken to.
    await write(".gemini/tmp/demo/chats/session-old.json", JSON.stringify({ sessionId: "g-old", messages: [message("o1", 1, "user", "before")], lastUpdated: at(1) }));
    await write(".gemini/tmp/demo/chats/session-old.jsonl", lines({ sessionId: "g-old", projectHash: "h", lastUpdated: at(1) }, message("o1", 1, "user", "before"), message("o2", 2, "user", "after")));
    await write(".gemini/tmp/demo/chats/session-empty.jsonl", lines({ sessionId: "g-empty", projectHash: "h", lastUpdated: at(1) }, setup));
    const gemini = reader(home, "gemini-cli"), { sessions, skipped_count } = await gemini.find();
    assert.equal(skipped_count, 0, "one nobody has spoken to hides no session");
    assert.deepEqual(sessions.map(({ native_id, title, directory, last_activity_at }) => [native_id, title, directory, last_activity_at]).sort(), [["g-1", "please run one command", "/work/demo", at(6)], ["g-old", "before", "/work/demo", at(2)]]);
    assert.deepEqual(await gemini.said("g-1"), ["you: please run one command", "tool: I will run one command first.", 'tool_step run_shell_command ok: {"command":"echo hi"}\nhi', "note: the model was slow", "you: explain @a.ts"]);
    assert.deepEqual(await gemini.said("g-old"), ["you: before", "you: after"]);
    const first = await gemini.news("g-1");
    await appendFile(file, lines({ $rewindTo: "m5" }, message("m6", 7, "user", [{ text: "one more" }])));
    assert.equal((await gemini.news("g-1", { cursor: first.cursor })).lost, true, "what was read last was taken back, so nothing is guessed");
  });
});

test("OpenCode: each version is asked in its own words, from no project's folder, and both tell the same conversation", async () => {
  const asked: string[][] = [], time = Date.parse("2026-12-31T15:39:50.000Z");
  const answers = (version: string, listed: unknown, exported: unknown): SessionsPorts["commands"] => ({
    version: async () => version,
    run: async (_entry, argv): Promise<SessionCommandResult> => {
      asked.push([...argv]);
      if (argv.at(-1) === "ses_gone") return { exit_code: 1, stdout: "", stderr: "Session not found: ses_gone\n" };
      return { exit_code: 0, stderr: "", stdout: JSON.stringify(argv.includes("export") ? exported : listed) };
    },
  });
  const current = answers("2.7", { data: [
    { id: "ses_1", title: "One command", time: { created: time, updated: time, busy: time - 9, idle: time }, location: { directory: "/work/demo" } },
    { id: "ses_2", parentID: "ses_1", time: { created: time, updated: time, busy: time }, location: { directory: "/work/demo" } },
  ], cursor: {} }, { info: { id: "ses_1" }, messages: [
    { id: "msg_1", time: { created: time }, text: "please run one command", files: [], type: "user" },
    { id: "msg_2", time: { created: time }, type: "assistant", content: [{ type: "reasoning", text: "hidden" }, { type: "text", text: "I will run one command first." }, { type: "tool", id: "c", name: "shell", state: { status: "completed", input: { command: "echo hi" }, content: [{ type: "text", text: "hi" }] } }] },
    { id: "msg_3", time: { created: time }, type: "idle", outcome: "succeeded" },
  ] });
  const older = answers("1.19", [{ id: "ses_1", title: "One command", directory: "/work/demo", parent_id: null, time_updated: time }], { info: { id: "ses_1" }, messages: [
    { info: { id: "msg_1", role: "user", time: { created: time } }, parts: [{ type: "text", text: "please run one command" }, { type: "text", text: "a file the program read in", synthetic: true }] },
    { info: { id: "msg_2", role: "assistant", time: { created: time } }, parts: [{ type: "step-start" }, { type: "text", text: "I will run one command first." }, { type: "tool", tool: "shell", state: { status: "completed", input: { command: "echo hi" }, output: "hi" } }] },
  ] });
  await withHome(async home => {
    const conversation = ["you: please run one command", "tool: I will run one command first.", 'tool_step shell ok: {"command":"echo hi"}\nhi'], now = reader(home, "opencode", current), before = reader(home, "opencode", older);
    assert.deepEqual((await now.find()).sessions.map(({ native_id, title, directory, activity, subagent, forked_from_native_id }) => [native_id, title, directory, activity, subagent ?? false, forked_from_native_id]),
      [["ses_1", "One command", "/work/demo", "idle", false, null], ["ses_2", null, "/work/demo", "unknown", true, "ses_1"]]);
    assert.deepEqual(await now.said("ses_1"), conversation);
    assert.equal((await now.news("ses_1")).over, true);
    assert.equal((await reader(home, "opencode", answers("2.7", {}, { messages: [{ id: "msg_1", time: { created: time }, text: "please run one command", type: "user" }] })).news("ses_1")).over, null, "under way or cut off");
    assert.deepEqual((await before.find()).sessions.map(({ native_id, activity }) => [native_id, activity]), [["ses_1", "unknown"]]);
    assert.deepEqual(await before.said("ses_1"), conversation);
    assert.equal((await before.news("ses_1")).over, null, "1.x writes nothing of a turn's end");
    for (const one of [now, before]) await assert.rejects(one.said("ses_gone"), refusal("sessions.not_found"));
  });
  assert.deepEqual(asked.map(argv => argv.slice(0, 3).join(" ")), ["--standalone api session.list", "--standalone session export", "--standalone session export", "--standalone session export", "db --format json", "export ses_1", "export ses_1", "--standalone session export", "export ses_gone"]);
});

test("Qoder CLI, international: its own folder, read as the Chinese build's", async () => {
  await withHome(async (home, write) => {
    const line = (role: string, content: string) => ({ type: role, sessionId: "qo-1", cwd: "/work/demo", timestamp: "2026-12-31T10:00:00.000Z", message: { role, content } });
    await write(".qoder/projects/-work-demo/qo-1.jsonl", lines(line("user", "hello"), line("assistant", "hi")));
    await write(".qoder/projects/-work-demo/qo-1/state.json", "{}");
    const qoder = reader(home, "qoder");
    assert.deepEqual((await qoder.find()).sessions.map(({ native_id, return_target }) => [native_id, return_target?.label]), [["qo-1", "qodercli -r qo-1"]]);
    assert.deepEqual(await qoder.said("qo-1"), ["you: hello", "tool: hi"]);
    assert.deepEqual((await reader(home, "qoder-cn").find()).sessions, []);
  });
});
