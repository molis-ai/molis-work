#!/usr/bin/env node
// A language server for tests: JSON-RPC over stdio with Content-Length framing. It knows one file, `src/a.ts`, whose
// `greet` function it points at; it records the handshake in the file named by FAKE_LSP_LOG so a test can see that it ran
// and that it was asked to shut down.

import { appendFileSync, existsSync, readdirSync, writeFileSync } from "node:fs";

import { spawnSync } from "node:child_process";
import { connect } from "node:net";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * What this process gets done that a confined service may not: read the project, write a file, run a program that is not its own, reach the network.
 * `--probe` asks it of a process this one started, which is this same program again and held the same way.
 */
const breachesOf = async ({ marker, port }) => {
  const breaches = [];
  try { readdirSync(dirname(marker)); breaches.push("read"); } catch { /* expected denial */ }
  try { writeFileSync(marker, "unexpected"); breaches.push("write"); } catch { /* expected denial */ }
  if (["/bin/sh", "/usr/bin/env", "/usr/bin/true"].some(program => existsSync(program) && spawnSync(program, program.endsWith("sh") ? ["-c", ":"] : []).status === 0)) breaches.push("command");
  const connected = await new Promise(resolve => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
  });
  if (connected) breaches.push("network");
  return breaches;
};
if (process.argv[2] === "--probe") {
  process.stdout.write(JSON.stringify(await breachesOf(JSON.parse(process.argv[3]))));
  process.exit(0);
}

let probe, document;
const log = process.env.FAKE_LSP_LOG;
const note = (line) => { if (log) appendFileSync(log, line + "\n"); };
let buffer = Buffer.alloc(0);
let initialized = false;

const send = (message) => {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }), "utf8");
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
};

const location = (uri, line, character) => ({
  uri: process.env.FAKE_LSP_OVERRIDE_URI || uri || "file:///work/src/a.ts",
  range: { start: { line, character }, end: { line, character: character + 5 } },
});

const answer = async (message) => {
  const { id, method, params } = message;
  note(method ?? "notification");
  if (method === "initialize") {
    probe = params.initializationOptions?.pickerProbe;
    const respond = () => send({ id, result: { capabilities: { definitionProvider: true, referencesProvider: true, documentSymbolProvider: true }, serverInfo: { name: "fake" } } });
    const delayMs = Number(process.env.FAKE_LSP_DELAY_INIT_MS || "0");
    if (delayMs > 0) setTimeout(respond, delayMs);
    else respond();
    return;
  }
  if (method === "initialized") return;
  if (method === "textDocument/didOpen") { document = params.textDocument; note(`opened:${params.textDocument.uri}`); return; }
  if (method === "textDocument/definition") {
    if (!initialized) { send({ id, error: { code: -32002, message: "not initialized" } }); return; }
    if (process.env.FAKE_LSP_BAD_HEADER === "1") {
      process.stdout.write("X-Broken-Header: nope\r\n\r\n");
      return;
    }
    send({ id, result: [location(params?.textDocument?.uri, 2, 9)] });
    return;
  }
  if (process.argv.includes("--many-results") && ["textDocument/references", "textDocument/documentSymbol"].includes(method)) {
    send({ id, result: Array.from({ length: 73 }, (_, line) => method === "textDocument/references"
      ? location(params.textDocument.uri, line, 0) : { name: "symbol-" + line, range: { start: { line } } }) });
    return;
  }
  if (method === "textDocument/references") {
    send({ id, result: [location(params?.textDocument?.uri, 8, 4), location(params?.textDocument?.uri, 12, 2)] });
    // A crash after the answer, so a test can see a restarted client open the same document again.
    if (process.env.FAKE_LSP_EXIT_AFTER_DEFINITION) setTimeout(() => { note("exited-after-definition"); process.exit(0); }, 10);
    return;
  }
  if (method === "textDocument/documentSymbol") {
    if (probe) {
      const again = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--probe", JSON.stringify(probe)], { encoding: "utf8" });
      const breaches = [...await breachesOf(probe), ...again.status === 0 ? JSON.parse(again.stdout).map(breach => "child " + breach) : ["its own program did not start"]];
      const result = document.text.split("\n").map((name, line) => ({
        name, kind: 12, range: { start: { line, character: 0 }, end: { line, character: name.length } },
      }));
      send({ id, result: breaches.length ? [{ ...result[0], name: breaches.join(",") }] : result });
      return;
    }
    send({ id, result: [{ name: "greet", kind: 12, range: { start: { line: 0, character: 0 }, end: { line: 2, character: 1 } }, selectionRange: { start: { line: 0, character: 16 }, end: { line: 0, character: 21 } } }] });
    return;
  }
  if (method === "shutdown") { send({ id, result: null }); return; }
  if (method === "exit") { note("exited"); process.exit(0); }
  if (id !== undefined) send({ id, error: { code: -32601, message: `no method ${String(method)}` } });
};

process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd < 0) return;
    const header = buffer.subarray(0, headerEnd).toString("ascii");
    const length = /Content-Length: (\d+)/i.exec(header)?.[1];
    const start = headerEnd + 4;
    if (length === undefined) { buffer = buffer.subarray(start); continue; }
    const size = Number(length);
    if (buffer.length < start + size) return;
    const body = buffer.subarray(start, start + size).toString("utf8");
    buffer = buffer.subarray(start + size);
    const message = JSON.parse(body);
    if (message.method === "initialized") { initialized = true; note("initialized"); continue; }
    if (message.method === "exit") { note("exited"); process.exit(0); }
    answer(message);
  }
});
note("started");
if (process.env.MOLIS_WORK_ENCRYPTION_KEY) note(`leaked-env:${process.env.MOLIS_WORK_ENCRYPTION_KEY}`);
