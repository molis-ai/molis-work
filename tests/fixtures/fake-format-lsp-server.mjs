#!/usr/bin/env node
// A language server for the check before review (A4-2): it keeps each open document's text, publishes one error (code E1) per
// line containing BAD, and formats by removing trailing spaces — the whole document, or only the lines of a range. Before it
// answers the handshake it asks the client for its configuration and waits for the answer, as real servers do.
// A line `NEEDS x` is an error (E2) while no open document has a line `HAS x`: one file can be right only once another is there.
// FAKE_LSP_PULL=1 also offers pull diagnostics, FAKE_LSP_SLOW=<ms> each answer taking that long, one after another, unless it was called off; a line `SLOW <ms>` makes it so for its own file. FAKE_LSP_LOG=<file>: what it answered; FAKE_LSP_NO_FORMAT=1 offers no formatting; FAKE_LSP_FORMAT_ERROR=1 fails it. FAKE_LSP_EXIT=<word>: it dies of a text with that word.

import { appendFileSync } from "node:fs";

let buffer = Buffer.alloc(0);
const docs = new Map();
let nextId = 1000, pendingInit, line = Promise.resolve();
const calledOff = new Set();

const send = (message) => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }), "utf8");
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
};
const errors = (text) => text.split("\n").flatMap((line, index) => line.includes("BAD")
  ? [{ range: { start: { line: index, character: 0 }, end: { line: index, character: line.length } }, severity: 1, code: "E1", message: `${process.env.FAKE_LSP_MESSAGE ?? "bad line"}\nmore detail` }]
  : line.startsWith("NEEDS ") && ![...docs.values()].some(held => held.text.split("\n").includes(line.replace("NEEDS", "HAS")))
  ? [{ range: { start: { line: index, character: 0 }, end: { line: index, character: line.length } }, severity: 1, code: "E2", message: `${line.slice(6)} is nowhere` }] : []);
const publish = ({ uri, version }, text, previous) => {
  const sendReport = (report, result) => send({ method: "textDocument/publishDiagnostics", params: {
    uri, ...(process.env.FAKE_LSP_UNVERSIONED ? {} : { version: report }), diagnostics: result,
  } });
  if (previous !== undefined && process.env.FAKE_LSP_STALE && text.includes("BAD new")) {
    setTimeout(() => sendReport(previous, []), 20);
    setTimeout(() => sendReport(version, errors(text)), 700);
  } else sendReport(version, errors(text));
};
const trimmed = (lines, from, to) => lines.flatMap((line, index) => index >= from && index <= to && /[ ]+$/.test(line)
  ? [{ range: { start: { line: index, character: line.replace(/[ ]+$/, "").length }, end: { line: index, character: line.length } }, newText: "" }] : []);

const log = (line) => { if (process.env.FAKE_LSP_LOG) appendFileSync(process.env.FAKE_LSP_LOG, line + "\n"); };
const answer = (message) => {
  const { id, method, params } = message;
  if (method === "initialize" || method === "textDocument/documentSymbol") log(method);
  if (id !== undefined && method === undefined) {
    if (pendingInit && message.id === pendingInit.asked) { const respond = pendingInit.respond; pendingInit = undefined; respond(); }
    return;
  }
  if (method === "initialize") {
    const capabilities = { definitionProvider: true, ...(process.env.FAKE_LSP_NO_FORMAT ? {} : { documentFormattingProvider: true, documentRangeFormattingProvider: true }),
      ...(process.env.FAKE_LSP_TS_REQUEST ? { executeCommandProvider: { commands: ["typescript.tsserverRequest"] } } : {}),
      ...(process.env.FAKE_LSP_PULL ? { diagnosticProvider: { interFileDependencies: false, workspaceDiagnostics: false } } : {}) };
    const asked = nextId++;
    pendingInit = { asked, respond: () => send({ id, result: { capabilities } }) };
    send({ id: asked, method: "workspace/configuration", params: { items: [{ section: "fake" }] } });
    return;
  }
  if (method === "textDocument/didOpen" || method === "textDocument/didChange") {
    const document = params.textDocument;
    const previous = docs.get(document.uri);
    if (method.endsWith("didOpen") && previous) return;
    const text = method.endsWith("didOpen") ? document.text : params.contentChanges.at(-1).text;
    docs.set(document.uri, { text, version: document.version });
    if (process.env.FAKE_LSP_EXIT && text.includes(process.env.FAKE_LSP_EXIT)) process.exit(1);
    publish(document, text, previous?.version);
    for (const [uri, held] of docs) if (uri !== document.uri && held.text.includes("NEEDS ")) publish({ uri, version: held.version }, held.text);
    return;
  }
  if (method === "textDocument/didClose") { docs.delete(params.textDocument.uri); return; }
  if (method === "textDocument/documentSymbol") { send({ id, result: [] }); return; }
  if (method === "workspace/executeCommand" && params.command === "typescript.tsserverRequest") {
    const [command, { file }] = params.arguments;
    const body = command === "semanticDiagnosticsSync" ? errors(docs.get(file)?.text ?? "").map(error => ({
      category: "error", message: error.message, code: 1001, startLocation: { line: error.range.start.line + 1, offset: 1 },
    })) : [];
    send({ id, result: { success: true, body } });
    return;
  }
  if (method === "$/cancelRequest") { calledOff.add(params.id); return; }
  if (method === "textDocument/diagnostic") {
    const say = () => { log(method); send({ id, result: { kind: "full", items: errors(text) } }); }, text = docs.get(params.textDocument.uri)?.text ?? "", slow = /^SLOW (\d+)/m.exec(text)?.[1] ?? process.env.FAKE_LSP_SLOW;
    if (slow) line = line.then(() => calledOff.has(id) ? undefined : new Promise(resolve => setTimeout(() => { say(); resolve(); }, Number(slow)))); else say();
    return;
  }
  if (method === "textDocument/formatting" || method === "textDocument/rangeFormatting") {
    if (process.env.FAKE_LSP_FORMAT_ERROR) {
      send({ id, error: { code: -32603, message: "rustfmt.toml: unknown key `max_widht`" } });
      return;
    }
    if (process.env.FAKE_LSP_CUSTOM_EDITS) {
      send({ id, result: JSON.parse(process.env.FAKE_LSP_CUSTOM_EDITS) });
      return;
    }
    const lines = (docs.get(params.textDocument.uri)?.text ?? "").split("\n");
    const from = params.range?.start.line ?? 0;
    const to = params.range?.end.line ?? lines.length - 1;
    send({ id, result: trimmed(lines, from, to) });
    return;
  }
  if (method === "shutdown") { send({ id, result: null }); return; }
  if (method === "exit") process.exit(0);
  if (id !== undefined) send({ id, error: { code: -32601, message: `no method ${String(method)}` } });
};

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd < 0) return;
    const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, headerEnd).toString("ascii"))?.[1]);
    const start = headerEnd + 4;
    if (buffer.length < start + length) return;
    const message = JSON.parse(buffer.subarray(start, start + length).toString("utf8"));
    buffer = buffer.subarray(start + length);
    if (message.method === "initialized") continue;
    answer(message);
  }
});
