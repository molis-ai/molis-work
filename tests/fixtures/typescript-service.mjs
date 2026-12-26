#!/usr/bin/env node
// A TypeScript language service for tests, put together like the one people install: a small LSP front that forks the `tsserver` of the
// `typescript` package beside it, and asks that for a document's definitions.

import { fork, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const [, , mark, otherProgram] = process.argv;
// It makes a folder for its `tsserver` before it does anything, and goes no further without one. Only its own may be there, and it may write nowhere else.
const strangers = [...readdirSync(tmpdir()), ...homedir() === tmpdir() ? [] : [homedir()]];
writeFileSync(join(mkdtempSync(join(tmpdir(), "typescript-service-")), "started"), "");
let outside = false;
try { mkdirSync(join(tmpdir(), "..", `outside-${process.pid}`)); outside = true; } catch { /* expected denial */ }
// Whoever clears the folder on macOS does it from outside the confinement: a link in it would lead them out. On Linux it goes with the namespace.
let link = false;
if (process.platform === "darwin") try { symlinkSync(mark, join(tmpdir(), "way-out")); link = true; } catch { /* expected denial */ }
const tsserver = fork(createRequire(import.meta.url).resolve("typescript/lib/tsserver.js"),
  ["--useNodeIpc", "--disableAutomaticTypingAcquisition", "--fixture", mark], { silent: true });
tsserver.on("error", () => process.exit(1));
tsserver.on("exit", () => process.exit(1));
// One more of its own that ends with nothing: whoever started the service has to end it.
spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "stays", mark], { stdio: "inherit" });
const waiting = new Map();
let sequence = 0;
tsserver.on("message", message => { if (message.type === "response") waiting.get(message.request_seq)?.(message); });
const ask = (command, args) => new Promise(resolve => {
  const seq = ++sequence;
  waiting.set(seq, resolve);
  tsserver.send({ seq, type: "request", command, arguments: args });
});

const send = message => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }), "utf8");
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
};
const position = ({ line, offset }) => ({ line: line - 1, character: offset - 1 });
const answer = async ({ id, method, params }) => {
  if (method === "textDocument/didOpen") {
    const { uri, text } = params.textDocument;
    tsserver.send({ seq: ++sequence, type: "request", command: "open", arguments: { file: decodeURIComponent(new URL(uri).pathname), fileContent: text, scriptKindName: "TS" } });
  } else if (method === "textDocument/documentSymbol") {
    const reply = await ask("navtree", { file: decodeURIComponent(new URL(params.textDocument.uri).pathname) });
    const fromChild = `process.exit(require("node:child_process").spawnSync(${JSON.stringify(otherProgram)}, ["-e", ""]).status === 0 ? 0 : 1)`;
    const other = strangers.length ? `its folder held ${strangers.join()}` : outside ? "it wrote outside its folder" : link ? "it made a link out of its folder" : spawnSync(otherProgram, ["-e", ""]).status === 0 ? "another program ran" : spawnSync(process.execPath, ["-e", fromChild]).status !== 1 ? "a child ran another program" : undefined;
    send({ id, result: (reply.body?.childItems ?? []).map(item => ({ name: other ?? item.text, kind: 12, range: { start: position(item.spans[0].start), end: position(item.spans[0].end) } })) });
  } else if (method === "exit") process.exit(0);
  else if (id !== undefined) send({ id, result: method === "initialize" ? { capabilities: { documentSymbolProvider: true } } : null });
};
let buffer = Buffer.alloc(0);
process.stdin.on("data", chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const header = buffer.indexOf("\r\n\r\n");
    if (header < 0) return;
    const size = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, header).toString("ascii"))[1]);
    if (buffer.length < header + 4 + size) return;
    const message = JSON.parse(buffer.subarray(header + 4, header + 4 + size).toString("utf8"));
    buffer = buffer.subarray(header + 4 + size);
    void answer(message);
  }
});
