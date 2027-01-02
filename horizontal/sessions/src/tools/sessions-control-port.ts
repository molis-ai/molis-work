import { execFile, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { inheritableEnvironment } from "@molis-ai/molis-work-contracts/platform/local-process";
import { EXTERNAL_SESSION_NATIVE_ID_PATTERN, externalTool, type ExternalToolEntry, type ExternalToolId } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { startProgram } from "@molis-ai/molis-work-host-base";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { LOCAL_SEARCH_PATH_SYNTAX } from "@molis-ai/molis-work-service-runtime-host";
import { readSessionSourceFailure, type SessionAsk, type SessionControlEvent, type SessionControlPort, type SessionControlRun, type SessionFileChange } from "../ports.js";
import { codexStepName } from "./sessions-codex-rpc.js";

/**
 * Runs the person's own tools on their own sessions (S-sessions-control-person, specs/sessions-rebuild/control-design.md). Unlike the
 * reads beside it, a run starts in the session's folder with the person's own environment, so the tool's settings and hooks there
 * apply exactly as when they open it in a terminal: the person's decision of 2026-12-21. The arguments are fixed here, the message
 * goes through the tool's own protocol on stdin and nothing passes a shell.
 */

// L5: one line of a tool's protocol, held whole to be parsed. Past it the run ends; the tool keeps its own record.
const LINE_MAX_BYTES = 64 * 1024 * 1024;
/** A tool that has no more work and still does not leave (a hung MCP server of its own) is ended, or the session would stay taken. */
const LEAVE_MS = 10_000;
/** What a tool wrote last is still read after it left; something it started can hold those streams open for as long as it lives. */
const STREAMS_MS = 2_000;

/** How often, and how many times, a killed process is looked for before it is left to the system. */
const GONE_MS = 10, GONE_TRIES = 200;

type Outcome = Extract<SessionControlEvent, { kind: "ended" }>["outcome"];
type Emit = (event: SessionControlEvent) => void;

interface ControlPortOptions {
  homeRoot: string;
  sourceEnv: NodeJS.ProcessEnv;
  /** What a tool is told of the program that talks to it. */
  productVersion: string;
  resolveBinary(tool: ExternalToolEntry, signal: AbortSignal): Promise<{ binary: string; env: NodeJS.ProcessEnv }>;
}

interface ProcessRow { pid: number; parent: number; started: string }

/** Every process below `root`, with its start time so a reused pid is never taken for it. The tools give each command its own group, so killing the tool's group misses them. */
async function processesBelow(root: number): Promise<ProcessRow[]> {
  const rows = (await listProcesses()).map(line => /^\s*(\d+)\s+(\d+)\s+(.+)$/u.exec(line)).flatMap(match => match ? [{ pid: Number(match[1]), parent: Number(match[2]), started: match[3]!.trim() }] : []);
  const below: ProcessRow[] = [];
  for (let parents = new Set([root]); parents.size;) {
    const children = rows.filter(row => parents.has(row.parent));
    below.push(...children);
    parents = new Set(children.map(row => row.pid));
  }
  return below;
}

function listProcesses(): Promise<string[]> {
  return new Promise(resolve => {
    execFile("/bin/ps", ["-axo", "pid=,ppid=,lstart="], { maxBuffer: 8 * 1024 * 1024, env: { LC_ALL: "C" } }, (error, stdout) => resolve(error ? [] : stdout.split("\n")));
  });
}

/** Settles once they are gone: a killed process is still there for a moment. */
async function endProcesses(targets: readonly ProcessRow[]): Promise<void> {
  if (!targets.length) return;
  const now = new Set((await listProcesses()).map(line => line.trim().replace(/^(\d+)\s+\d+\s+/u, "$1 "))), signal = (pid: number, name: NodeJS.Signals | 0) => { try { return process.kill(pid, name); } catch { return false; } };
  const ended = targets.flatMap(({ pid, started }) => now.has(`${pid} ${started}`) && signal(pid, "SIGKILL") ? [pid] : []);
  for (let tries = 0; tries < GONE_TRIES && ended.some(pid => signal(pid, 0)); tries++) await new Promise(resolve => setTimeout(resolve, GONE_MS));
}

/** Why there is no program to start: it is not on this computer, or it is and could not be run or told apart. */
const toolFailure = (error: unknown) => readSessionSourceFailure(error)?.kind === "tool_missing" ? "tool_missing" : "tool_unusable";

abstract class ToolRun implements SessionControlRun {
  protected child: ChildProcessWithoutNullStreams | null = null;
  protected interrupted = false;
  private outcome: Outcome | null = null;
  private below: ProcessRow[] = [];
  private queued: Array<{ id: string; text: string }> = [];
  private ready = false;
  private killed = false;
  private settle!: () => void;
  readonly over = new Promise<void>(resolve => { this.settle = resolve; });

  constructor(protected readonly emit: Emit) {}

  protected abstract message(payload: Record<string, unknown>): void;
  protected abstract hand(id: string, text: string): void;
  protected abstract askToStop(): void;
  abstract answer(askId: string, answer: Parameters<SessionControlRun["answer"]>[1]): void;

  async launch(command: Promise<{ binary: string; env: NodeJS.ProcessEnv }>, argv: readonly string[], cwd: string, begin: () => void): Promise<void> {
    let resolved: { binary: string; env: NodeJS.ProcessEnv };
    try { resolved = await command; } catch (error) { this.leave(toolFailure(error)); return; }
    if (this.killed) { this.leave("stopped"); return; }
    const child = this.child = startProgram<ChildProcessWithoutNullStreams>(resolved.binary, argv, { cwd, env: resolved.env, stdio: ["pipe", "pipe", "pipe"] });
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      void endProcesses(this.below).then(() => { this.leave(this.outcome ?? (this.interrupted || this.killed ? "stopped" : "tool_failed")); });
    };
    child.on("error", leave);
    child.on("exit", () => {
      void endProcesses(this.below);
      setTimeout(leave, STREAMS_MS).unref();
    });
    child.on("close", leave);
    child.stdin.on("error", () => { /* the tool left first; "close" tells */ });
    child.stderr.resume();
    this.readLines(child);
    begin();
  }

  private leave(outcome: Outcome): void {
    try { this.emit({ kind: "ended", outcome }); } finally { this.settle(); }
  }

  private readLines(child: ChildProcessWithoutNullStreams): void {
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!line) continue;
        let payload: unknown;
        // A tool may print a notice of its own between two messages of the protocol.
        try { payload = JSON.parse(line); } catch { continue; }
        if (isRecord(payload) && !this.outcome) this.message(payload);
      }
      if (buffer.length > LINE_MAX_BYTES) { this.outcome ??= "tool_failed"; this.kill(); }
    });
  }

  protected write(payload: unknown): void {
    if (this.child?.stdin.writable) this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  /** The tool can take messages now. */
  protected open(): void {
    this.ready = true;
    for (const { id, text } of this.queued.splice(0)) this.hand(id, text);
  }

  inputState(): "open" | "done" | "closed" {
    if (this.killed || this.interrupted) return "closed";
    if (this.outcome === "done") return "done";
    return this.outcome || (this.child && !this.child.stdin.writable) ? "closed" : "open";
  }

  send(id: string, text: string): void {
    if (this.ready) this.hand(id, text);
    else this.queued.push({ id, text });
  }

  interrupt(): void {
    if (this.interrupted) return;
    this.interrupted = true;
    if (!this.child?.pid) { this.kill(); return; }
    // Taken before the tool lets go of them: afterwards they no longer lead back to it.
    void processesBelow(this.child.pid).then(rows => { this.below = rows; this.askToStop(); });
  }

  /** The tool is through: let it close its record and leave. */
  protected finish(outcome: Outcome): void {
    if (this.outcome) return;
    this.outcome = outcome;
    this.child?.stdin.end();
    setTimeout(() => { if (this.child?.exitCode === null && this.child.signalCode === null) this.kill(); }, LEAVE_MS).unref();
  }

  kill(): void {
    this.killed = true;
    const child = this.child;
    if (!child?.pid) return;
    void processesBelow(child.pid).then(rows => {
      this.below = [...this.below, ...rows];
      child.kill("SIGKILL");
    });
  }
}

const words = (value: unknown): string | null => typeof value === "string" && value ? value : null;

type Asked = Pick<SessionAsk, "wants" | "reason" | "rest">;
/** The rest of what was asked, for a person to read; nothing when there is none. */
const restOf = (rest: Record<string, unknown>): Pick<SessionAsk, "rest"> => Object.keys(rest).length ? { rest: JSON.stringify(rest, null, 2) } : {};
const reasonOf = (reason: unknown): Pick<SessionAsk, "reason"> => typeof reason === "string" && reason ? { reason } : {};

/**
 * What one of Claude Code's own tools would do, every argument said one way or another. Any other tool, and arguments that read otherwise, are
 * shown whole as they came. `why`: what made it ask, as it says. What it offers to remember is left out: a yes does not take it up.
 */
function claudeAsks(tool: unknown, input: Record<string, unknown>, why: Record<string, unknown>): Asked {
  const { command, description, file_path: path, content, old_string: from, new_string: to, replace_all: all, ...others } = input;
  const asked = Object.fromEntries(Object.entries(why).filter(([, value]) => words(value))), rest = { ...others, ...asked };
  const none = (...values: unknown[]) => values.every(value => value === undefined);
  if (tool === "Bash" && words(command) && none(path, content, from, to, all)) return { wants: { kind: "command", command: command as string }, ...(words(description) ? { reason: description as string } : {}), ...restOf(none(description) || words(description) ? rest : { ...rest, description }) };
  if (tool === "Write" && typeof path === "string" && typeof content === "string" && none(command, description, from, to, all)) return { wants: { kind: "files", changes: [{ path, after: content }] }, ...restOf(rest) };
  // An empty text to replace makes a new file.
  if (tool === "Edit" && typeof path === "string" && typeof from === "string" && typeof to === "string" && none(command, description, content) && (none(all) || typeof all === "boolean")) {
    return { wants: { kind: "files", changes: [{ path, before: from || null, after: to }], ...(all ? { everywhere: true as const } : {}) }, ...restOf(rest) };
  }
  return { wants: { kind: "other", detail: JSON.stringify(input, null, 2) }, ...restOf(asked) };
}

/**
 * The files of a Codex change: an added or deleted one comes as its whole text, a changed one as a unified diff, read back into the parts it
 * touches with the diff's own line about where they are. Undefined when one of them reads otherwise: then the change cannot be shown.
 */
function codexChanges(changes: readonly unknown[]): readonly SessionFileChange[] | undefined {
  const files = changes.map((change): SessionFileChange | undefined => {
    if (!isRecord(change) || typeof change.path !== "string" || typeof change.diff !== "string" || !isRecord(change.kind)) return undefined;
    const { path, diff, kind } = change, moved = words(kind.move_path);
    if (kind.type === "add") return { path, before: null, after: diff };
    if (kind.type === "delete") return { path, before: diff, after: null };
    const lines = diff.split("\n"), first = lines.findIndex(line => line.startsWith("@@"));
    if (kind.type !== "update" || first < 0 && !moved) return undefined;
    const before: string[] = [], after: string[] = [];
    let mark = " ";
    for (const line of first < 0 ? [] : lines.slice(first)) {
      // The diff's own line on where a part is, and its note on the line before that it ends the file with no line break.
      if (line.startsWith("@@")) { before.push(line); after.push(line); continue; }
      const note = line.startsWith("\\");
      if (!note) mark = line[0] ?? "";
      const text = note ? line : line.slice(1);
      if (mark === " " || mark === "-") before.push(text);
      if (mark === " " || mark === "+") after.push(text);
    }
    return { path, before: before.join("\n"), after: after.join("\n"), ...(moved ? { moved_to: moved } : {}) };
  });
  return files.length && files.every(file => file !== undefined) ? files : undefined;
}

/** Claude Code over its stream-json protocol: one user message a line in, its events a line out. */
class ClaudeRun extends ToolRun {
  static readonly argv = (nativeId: string, fresh: boolean) => ["-p", fresh ? "--session-id" : "--resume", nativeId, "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--replay-user-messages",
    "--permission-prompt-tool", "stdio",
    // A choice of answers has no place to be made here; without the tool the model asks in words, and the person replies in words.
    "--disallowedTools", "AskUserQuestion"];
  private readonly undelivered = new Set<string>();
  private readonly asked = new Map<string, unknown>();
  private signedOut = false;

  begin(): void { this.open(); }

  protected hand(uuid: string, text: string): void {
    this.undelivered.add(uuid);
    this.write({ type: "user", uuid, session_id: "", parent_tool_use_id: null, message: { role: "user", content: text } });
  }

  protected askToStop(): void { this.write({ type: "control_request", request_id: "molis-stop", request: { subtype: "interrupt" } }); }

  answer(askId: string, answer: Parameters<SessionControlRun["answer"]>[1]): void {
    if (!this.asked.has(askId)) return;
    const input = this.asked.get(askId);
    this.asked.delete(askId);
    this.write({ type: "control_response", response: { subtype: "success", request_id: askId,
      response: answer === "allow" ? { behavior: "allow", updatedInput: input }
      : { behavior: "deny", message: answer === "deny" ? "The person declined this." : "The person could not be asked about this now. They have not refused it." } } });
  }

  protected message(event: Record<string, unknown>): void {
    switch (event.type) {
      case "user":
        if (typeof event.uuid === "string" && this.undelivered.delete(event.uuid)) this.emit({ kind: "delivered", message_id: event.uuid });
        return;
      case "assistant": {
        if (event.error === "authentication_failed") this.signedOut = true;
        const content: unknown[] = isRecord(event.message) && Array.isArray(event.message.content) ? event.message.content : [];
        const tools = content.flatMap(part => isRecord(part) && part.type === "tool_use" ? [part.name] : []);
        this.emit({ kind: "working", tool: words(tools.at(-1)) });
        return;
      }
      case "control_request": this.asks(event); return;
      case "control_cancel_request":
        if (typeof event.request_id === "string" && this.asked.delete(event.request_id)) this.emit({ kind: "answered", ask_id: event.request_id });
        return;
      case "result":
        if (this.interrupted) this.finish("stopped");
        else if (this.signedOut) this.finish("needs_login");
        // A message it has not taken yet starts another turn.
        else if (!this.undelivered.size) this.finish(event.is_error === true ? "tool_failed" : "done");
    }
  }

  private asks(event: Record<string, unknown>): void {
    const { request_id: id, request } = event;
    if (typeof id !== "string" || !isRecord(request)) return;
    if (request.subtype !== "can_use_tool" || !isRecord(request.input)) {
      this.write({ type: "control_response", response: { subtype: "error", request_id: id, error: "Not supported here" } });
      return;
    }
    this.asked.set(id, request.input);
    this.emit({ kind: "asking", ask: { ask_id: id, tool: words(request.tool_name) ?? "", directory: null, ...claudeAsks(request.tool_name, request.input, { blocked_path: request.blocked_path, decision_reason: request.decision_reason }) } });
  }
}

/** Codex over an app-server of its own, which holds the thread for the length of the run. */
class CodexRun extends ToolRun {
  private readonly replies = new Map<number, (result: unknown, error: Record<string, unknown> | null) => void>();
  private readonly undelivered = new Set<string>();
  private readonly asked = new Map<string, string | number>();
  private readonly changes = new Map<string, readonly SessionFileChange[] | undefined>();
  private turn: string | null = null;
  private lastId = 0;

  /** Without a thread it makes one of its own in the folder it runs in, and says its id. */
  constructor(emit: Emit, private threadId: string | null, private readonly directory: string, private readonly productVersion: string, private readonly made: (id: string) => void) { super(emit); }

  begin(): void {
    // `experimentalApi` is what lets a stopped turn's commands be ended (`thread/backgroundTerminals/clean`).
    this.request("initialize", { clientInfo: { name: "molis-work", version: this.productVersion }, capabilities: { experimentalApi: true } }, (_result, error) => {
      if (error) { this.finish("tool_failed"); return; }
      this.write({ jsonrpc: "2.0", method: "initialized" });
      if (this.threadId === null) {
        this.request("thread/start", { cwd: this.directory }, (result, refused) => {
          const id = isRecord(result) && isRecord(result.thread) ? words(result.thread.id) : null;
          if (refused || !id) { this.finish("tool_failed"); return; }
          this.threadId = id;
          this.made(id);
          this.open();
        });
      } else this.request("thread/resume", { threadId: this.threadId, excludeTurns: true }, (_thread, refused) => {
        if (!refused) this.open();
        // Third-party words: Codex 0.177.3 gives this refusal no code of its own. Read any other way it is an ordinary failure, never a second writer.
        else this.finish(/active writer/iu.test(String(refused.message)) ? "away" : "tool_failed");
      });
    });
  }

  private request(method: string, params: Record<string, unknown>, done: (result: unknown, error: Record<string, unknown> | null) => void): void {
    const id = ++this.lastId;
    this.replies.set(id, done);
    this.write({ jsonrpc: "2.0", id, method, params });
  }

  protected hand(id: string, text: string): void {
    this.undelivered.add(id);
    const message = { threadId: this.threadId, input: [{ type: "text", text }], clientUserMessageId: id };
    const start = () => this.request("turn/start", message, (result, error) => {
      if (error) this.finish("tool_failed");
      else if (isRecord(result) && isRecord(result.turn)) this.turn = words(result.turn.id);
    });
    // The turn it was meant for may end first; then it starts the next one.
    if (this.turn) this.request("turn/steer", { ...message, expectedTurnId: this.turn }, (_result, error) => { if (error) start(); });
    else start();
  }

  protected askToStop(): void {
    if (this.turn) this.request("turn/interrupt", { threadId: this.threadId, turnId: this.turn }, () => { /* `turn/completed` tells */ });
    else this.finish("stopped");
  }

  answer(askId: string, answer: Parameters<SessionControlRun["answer"]>[1]): void {
    const id = this.asked.get(askId);
    if (id === undefined) return;
    this.asked.delete(askId);
    // Codex tells the model of a decline as the person's own; nobody having been asked is an answer it did not get.
    this.write(answer === "unasked" ? { jsonrpc: "2.0", id, error: { code: -32000, message: "The person could not be asked about this now" } } : { jsonrpc: "2.0", id, result: { decision: answer === "allow" ? "accept" : "decline" } });
  }

  protected message(payload: Record<string, unknown>): void {
    const { id, method } = payload, params = isRecord(payload.params) ? payload.params : {};
    if (method === undefined) {
      const done = typeof id === "number" ? this.replies.get(id) : undefined;
      if (done) { this.replies.delete(id as number); done(payload.result, isRecord(payload.error) ? payload.error : null); }
    } else if (typeof id === "number" || typeof id === "string") this.asks(id, String(method), params);
    else this.notice(String(method), params);
  }

  private notice(method: string, params: Record<string, unknown>): void {
    // A thread of its own that Codex gave a part to tells about its turns here too; those are not this run's.
    if (typeof params.threadId === "string" && params.threadId !== this.threadId) return;
    if (method === "item/started" && isRecord(params.item)) {
      const { item } = params, type = words(item.type);
      if (type === "userMessage") {
        if (typeof item.clientId === "string" && this.undelivered.delete(item.clientId)) this.emit({ kind: "delivered", message_id: item.clientId });
        return;
      }
      if (type === "fileChange" && typeof item.id === "string" && Array.isArray(item.changes)) {
        this.changes.set(item.id, codexChanges(item.changes));
      }
      this.emit({ kind: "working", tool: codexStepName(item) });
    } else if (method === "turn/started" && isRecord(params.turn)) this.turn = words(params.turn.id);
    else if (method === "serverRequest/resolved") {
      const ask = String(params.requestId);
      if (this.asked.delete(ask)) this.emit({ kind: "answered", ask_id: ask });
    } else if (method === "turn/completed" && isRecord(params.turn)) this.completed(params.turn);
  }

  private completed(turn: Record<string, unknown>): void {
    this.turn = null;
    if (this.interrupted) {
      // An interrupted turn leaves its commands running until they are cleaned up.
      this.request("thread/backgroundTerminals/clean", { threadId: this.threadId }, () => this.finish("stopped"));
    } else if (turn.status === "failed") this.finish(isRecord(turn.error) && turn.error.codexErrorInfo === "unauthorized" ? "needs_login" : "tool_failed");
    else if (!this.undelivered.size) this.finish("done");
  }

  private asks(id: string | number, method: string, params: Record<string, unknown>): void {
    const refuse = () => { this.write({ jsonrpc: "2.0", id, error: { code: -32601, message: "Not supported here" } }); };
    const ask = (tool: string, wants: SessionAsk["wants"] | undefined, rest: Record<string, unknown> = {}) => {
      // A yes is only asked for what can be shown whole.
      if (!wants) { refuse(); return; }
      this.asked.set(String(id), id);
      this.emit({ kind: "asking", ask: { ask_id: String(id), tool, directory: words(params.cwd), wants, ...reasonOf(params.reason), ...restOf(rest) } });
    };
    // Left out: what names the call, what the card says in its own place, the command taken apart, and what else Codex offers to be answered with or to remember,
    // which a yes does not take up. All else is shown, where it runs included when that is not this computer.
    const { threadId: _thread, turnId: _turn, itemId, startedAtMs: _started, approvalId: _approval, environmentId, commandActions: _actions, availableDecisions: _decisions, proposedExecpolicyAmendment: _rule, proposedNetworkPolicyAmendments: _hosts,
      reason: _reason, cwd: _cwd, kind, command, grantRoot, ...others } = params;
    const more = Object.fromEntries(Object.entries(environmentId === "local" ? others : { environmentId, ...others }).filter(([, value]) => value !== null && value !== undefined));
    if (method === "item/commandExecution/requestApproval") {
      // Only a command it would run is one: words typed into something that runs already, or a kind that is new, are shown as they came.
      const runs = words(command) && (kind === undefined || kind === "command");
      const shown = { ...(kind === undefined ? {} : { kind }), ...(words(command) ? { command } : {}), ...more };
      ask("Shell", runs ? { kind: "command", command: command as string } : Object.keys(shown).length ? { kind: "other", detail: JSON.stringify(shown, null, 2) } : undefined, runs ? more : {});
    } else if (method === "item/fileChange/requestApproval" && !words(grantRoot)) {
      const changes = this.changes.get(String(itemId));
      ask("Edit", changes && { kind: "files", changes }, more);
    }
    // The rest asks for more than a yes to one thing (a whole folder, a wider permission, a form, a sign-in): refused here, and still there in the tool itself.
    else refuse();
  }
}

interface PreparedRun { run: ToolRun; argv: string[]; begin(): void }
/** `nativeId` null: a session of its own, whose id `made` hears once there is one. */
interface RunRequest { nativeId: string | null; directory: string; productVersion: string; emit: Emit; made(nativeId: string): void }
/** One driver a protocol; the register says which protocol a tool takes messages by. */
const DRIVERS: Readonly<Record<string, (request: RunRequest) => PreparedRun>> = {
  "claude stream-json": ({ nativeId, emit, made }) => {
    const run = new ClaudeRun(emit), id = nativeId ?? randomUUID();
    return { run, argv: ClaudeRun.argv(id, nativeId === null), begin: () => { if (nativeId === null) made(id); run.begin(); } };
  },
  "codex app-server": ({ nativeId, directory, productVersion, emit, made }) => { const run = new CodexRun(emit, nativeId, directory, productVersion, made); return { run, argv: ["app-server"], begin: () => run.begin() }; },
};
function driverOf(entry: ExternalToolId) {
  const send = externalTool(entry)?.sessions.send;
  return send?.via === "protocol" && Object.hasOwn(DRIVERS, send.protocol) ? DRIVERS[send.protocol] : undefined;
}

export function createSessionControlPort({ homeRoot, sourceEnv, productVersion, resolveBinary }: ControlPortOptions): SessionControlPort {
  /** The person's own environment, as a terminal of theirs would have it, less what would make the tool think it runs inside another session. */
  const command = async (tool: ExternalToolEntry, signal: AbortSignal) => {
    const { binary, env } = await resolveBinary(tool, signal);
    const own = inheritableEnvironment(sourceEnv, LOCAL_SEARCH_PATH_SYNTAX);
    for (const name of ["CLAUDECODE", ...tool.session_env ?? []]) delete own[name];
    return { binary, env: { ...own, PATH: env.PATH, HOME: homeRoot } };
  };
  return {
    supports: entry => driverOf(entry) !== undefined,
    async ready(entry, directory, signal) {
      const tool = externalTool(entry);
      if (!tool) return "tool_missing";
      try { await resolveBinary(tool, signal); } catch (error) { signal.throwIfAborted(); return toolFailure(error); }
      const folder = directory === null ? null : await fs.stat(directory).catch(() => null);
      return folder?.isDirectory() ? null : "folder_missing";
    },
    start({ entry, native_id: nativeId, directory, on }) {
      const tool = externalTool(entry), make = driverOf(entry);
      if (!tool || !make || nativeId.startsWith("-") || !EXTERNAL_SESSION_NATIVE_ID_PATTERN.test(nativeId)) throw new Error("Unsupported session control request");
      const { run, argv, begin } = make({ nativeId, directory, productVersion, emit: on, made: () => {} });
      void run.launch(command(tool, new AbortController().signal), argv, directory, begin);
      return run;
    },
    create({ entry, directory, on }) {
      const tool = externalTool(entry), make = driverOf(entry);
      if (!tool || !make) throw new Error("Unsupported session control request");
      return new Promise(resolve => {
        const { run, argv, begin } = make({ nativeId: null, directory, productVersion, made: native_id => { resolve({ native_id, run }); },
          emit: event => {
            // Over before there was a session: nothing to go on with, and nothing was said to it.
            if (event.kind === "ended") resolve(event.outcome === "done" || event.outcome === "stopped" || event.outcome === "away" ? "tool_failed" : event.outcome);
            on(event);
          } });
        void run.launch(command(tool, new AbortController().signal), argv, directory, begin);
      });
    },
  };
}
