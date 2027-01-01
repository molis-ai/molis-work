import { writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Stand-ins that speak the two tools' protocols as measured on Claude Code 2.1.295 and Codex 0.177.3 (specs/sessions-rebuild/control-design.md).
 * What a message says decides what they do: "ask" wants a command approved, "ask twice" two at once, "slow" runs one, "deaf" also ignores a stop, "crash" dies unread,
 * "leaves one" dies with a child still holding its streams, and "takes back" withdraws what it asked. JSON is asked for as it is: for Claude Code
 * the tool and its input, for Codex what comes with a command, or the files of a change. For Codex "folder" wants a whole folder, and "helper" has a thread of its own
 * finish while it goes on; a file "late" in the home makes a new thread take a moment.
 */
const COMMON = `
const fs = require("node:fs"), path = require("node:path"), { spawn } = require("node:child_process");
const home = process.env.HOME, note = (name, text) => fs.appendFileSync(path.join(home, name), text + "\\n");
const say = o => process.stdout.write(JSON.stringify(o) + "\\n");
// Like the real tools, a command gets a process group of its own.
const work = () => { const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" }); note("commands", String(c.pid)); return c; };
// What an Agent hands over stands among other words: its line that begins with "DO " says what to do.
const asked = text => /^DO (.+)$/m.exec(text)?.[1] ?? text;
const lines = on => require("node:readline").createInterface({ input: process.stdin }).on("line", l => on(JSON.parse(l)));
note("starts", JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), nested: process.env.CLAUDECODE ?? null, launch: process.env.NODE_OPTIONS ?? null }));`;
const CLAUDE = `#!${process.execPath}
if (process.argv[2] === "--version") { console.log("2.1.295 (Claude Code)"); process.exit(0); }
if (process.argv[2] === "agents") { try { process.stdout.write(require("node:fs").readFileSync(process.env.HOME + "/open.json")); } catch { console.log("[]"); } process.exit(0); }
${COMMON}
const at = Math.max(process.argv.indexOf("--resume"), process.argv.indexOf("--session-id")), id = process.argv[at + 1], projects = path.join(home, ".claude/projects"), file = fs.readdirSync(projects).map(dir => path.join(projects, dir, id + ".jsonl")).find(one => fs.existsSync(one)) ?? path.join(projects, fs.readdirSync(projects)[0], id + ".jsonl");
let child = null, deaf = false, asking = 0, holdExit = false;
const keep = o => fs.appendFileSync(file, JSON.stringify({ sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), ...o }) + "\\n");
const end = (extra = {}) => { if (!extra.is_error) keep({ type: "assistant", message: { role: "assistant", content: "Done." } }); say({ type: "result", subtype: "success", is_error: false, session_id: id, ...extra }); };
lines(m => {
  if (m.type === "user") {
    const text = asked(m.message.content);
    if (text === "crash") process.exit(3);
    holdExit = text === "hold exit";
    keep({ type: "user", uuid: m.uuid, message: m.message });
    if (text === "crash after") process.exit(3);
    if (text === "leaves one") { note("commands", String(spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "inherit" }).pid)); process.exit(3); }
    say({ type: "user", uuid: m.uuid, isReplay: true, message: m.message });
    if (text === "signed out") { say({ type: "assistant", error: "authentication_failed", message: { content: [] } }); return end({ is_error: true }); }
    if (text === "ask") return say({ type: "control_request", request_id: "ask-1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "npm test", description: "x" } } });
    if (text === "ask twice") { asking = 2; for (const n of [1, 2]) say({ type: "control_request", request_id: "twice-" + n, request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "echo " + n } } }); return; }
    if (text === "takes back") { say({ type: "control_request", request_id: "ask-3", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "npm test" } } });
      return setTimeout(() => { say({ type: "control_cancel_request", request_id: "ask-3" }); child = work(); }, 400); }
    if (text.startsWith("{")) return say({ type: "control_request", request_id: "ask-2", request: { subtype: "can_use_tool", ...JSON.parse(text) } });
    if (text === "slow" || text === "deaf") { deaf = text === "deaf"; child = work(); return say({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: {} }] } }); }
    end();
  } else if (m.type === "control_response") { note("answers", JSON.stringify(m.response.response)); if (--asking <= 0) end(); }
  else if (m.request?.subtype === "interrupt" && !deaf) { child?.kill("SIGKILL"); say({ type: "control_response", response: { subtype: "success", request_id: m.request_id } }); end({ subtype: "error_during_execution", is_error: true }); }
}).on("close", () => {
  if (!holdExit) process.exit(0);
  // Keep this process alive after the host has closed its input, until the test releases it.
  setInterval(() => { if (fs.existsSync(path.join(home, "release"))) process.exit(0); }, 20);
  note("closing", id);
});`;
const CODEX = `#!${process.execPath}
if (process.argv[2] === "--version") { console.log("codex-cli 0.177.3"); process.exit(0); }
${COMMON}
const file = path.join(home, "thread.json"), read = () => JSON.parse(fs.readFileSync(file, "utf8"));
let child = null, turn = null, n = 0;
const reply = (id, result) => say({ jsonrpc: "2.0", id, result }), tell = (method, params) => say({ jsonrpc: "2.0", method, params });
const done = status => { const t = turn; turn = null; tell("turn/completed", { threadId: read().id, turn: { id: t, status, error: null } }); };
lines(m => {
  if (m.method === "initialize") { note("clients", JSON.stringify({ version: m.params.clientInfo.version, cwd: process.cwd() })); return reply(m.id, {}); }
  if (m.method === "thread/list") return reply(m.id, { data: [{ id: read().id, name: null, preview: read().items[0]?.content?.[0]?.text ?? "Signup", cwd: read().cwd, updatedAt: 1797000000, status: { type: "notLoaded" } }], nextCursor: null });
  if (m.method === "thread/turns/list") return reply(m.id, { data: [{ id: "t1", status: "completed", startedAt: 1797000000, completedAt: 1797000000, items: read().items }], nextCursor: null });
  if (m.method === "thread/start") { fs.writeFileSync(file, JSON.stringify({ id: "01a29bf4-0000-7920-a60f-c403add62498", cwd: m.params.cwd, items: [] })); const made = () => reply(m.id, { thread: { id: read().id } }); return fs.existsSync(path.join(home, "late")) ? setTimeout(made, 1000) : made(); }
  if (m.method === "thread/resume") return fs.existsSync(path.join(home, "taken")) ? say({ jsonrpc: "2.0", id: m.id, error: { code: -32600, message: "thread t already has an active writer" } }) : reply(m.id, { thread: { id: "t" } });
  if (m.method === "turn/start" || m.method === "turn/steer") {
    if (m.method === "turn/start") { turn = "turn-" + ++n; reply(m.id, { turn: { id: turn, status: "inProgress" } }); } else reply(m.id, { turnId: turn });
    const t = read(), item = { type: "userMessage", id: "i" + t.items.length, clientId: m.params.clientUserMessageId, content: m.params.input }, text = asked(m.params.input[0].text);
    t.items.push(item); fs.writeFileSync(file, JSON.stringify(t));
    tell("item/started", { item });
    if (text === "ask") return say({ jsonrpc: "2.0", id: 900, method: "item/commandExecution/requestApproval", params: { threadId: read().id, turnId: turn, itemId: "c", command: "npm test", cwd: read().cwd } });
    if (text === "folder") return say({ jsonrpc: "2.0", id: 901, method: "item/fileChange/requestApproval", params: { threadId: read().id, turnId: turn, itemId: "f", grantRoot: "/" } });
    if (text.startsWith("{")) return say({ jsonrpc: "2.0", id: 900, method: "item/commandExecution/requestApproval", params: { threadId: read().id, turnId: turn, itemId: "c", cwd: read().cwd, ...JSON.parse(text) } });
    if (text.startsWith("[")) { tell("item/started", { item: { type: "fileChange", id: "g", changes: JSON.parse(text) } });
      return say({ jsonrpc: "2.0", id: 902, method: "item/fileChange/requestApproval", params: { threadId: read().id, turnId: turn, itemId: "g", reason: "tidy up" } }); }
    if (text === "helper") tell("turn/completed", { threadId: "another", turn: { id: "x", status: "completed", error: null } });
    if (text === "slow" || text === "helper") { child = work(); return tell("item/started", { item: { type: "commandExecution", id: "c" } }); }
    return done("completed");
  }
  if (m.id === 900 || m.id === 902 && !m.error) { note("answers", JSON.stringify(m.result)); return done("completed"); }
  if (m.id === 901 || m.id === 902) { note("answers", JSON.stringify(m.error ?? m.result)); return done("completed"); }
  if (m.method === "turn/interrupt") { reply(m.id, {}); return done("interrupted"); }
  if (m.method === "thread/backgroundTerminals/clean") { child?.kill("SIGKILL"); return reply(m.id, {}); }
}).on("close", () => process.exit(0));`;

/** Puts the two stand-ins on a search path of their own. */
export async function writeSessionTools(bin: string): Promise<void> {
  await writeFile(path.join(bin, "claude"), CLAUDE, { mode: 0o755 });
  await writeFile(path.join(bin, "codex"), CODEX, { mode: 0o755 });
}
