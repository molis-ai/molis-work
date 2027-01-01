#!/usr/bin/env node
// A language server over the real TypeScript: what it finds in an open file follows from every other file as it is open, or as it is on disk.
// It answers one request at a time, as `tsserver` does, each diagnostics taking TS_LSP_SLOW ms, unless it was called off. It offers pull diagnostics and definitions.
import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const open = new Map();
const calledOff = new Set(), slow = Number(process.env.TS_LSP_SLOW ?? 0);
let root = process.cwd(), buffer = Buffer.alloc(0), line = Promise.resolve();
const send = message => { const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }), "utf8"); process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`); process.stdout.write(body); };
const text = file => open.get(file)?.text ?? (existsSync(file) ? readFileSync(file, "utf8") : undefined);
const service = ts.createLanguageService({
  getCompilationSettings: () => ({ strict: true, noEmit: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: [] }),
  getScriptFileNames: () => [...new Set([...ts.sys.readDirectory(root, [".ts"]), ...open.keys()])],
  getScriptVersion: file => open.has(file) ? `open:${open.get(file).version}` : existsSync(file) ? `disk:${statSync(file).mtimeMs}:${statSync(file).size}` : "gone",
  getScriptSnapshot: file => { const held = text(file); return held === undefined ? undefined : ts.ScriptSnapshot.fromString(held); },
  getCurrentDirectory: () => root, getDefaultLibFileName: ts.getDefaultLibFilePath, fileExists: file => text(file) !== undefined, readFile: text, readDirectory: ts.sys.readDirectory, directoryExists: ts.sys.directoryExists, getDirectories: ts.sys.getDirectories,
});
const at = ({ fileName, textSpan }) => { const { line: row, character } = ts.getLineAndCharacterOfPosition(service.getProgram().getSourceFile(fileName), textSpan.start); return { uri: pathToFileURL(fileName).href, range: { start: { line: row, character }, end: { line: row, character } } }; };
const answer = ({ id, method, params }) => {
  const file = params?.textDocument?.uri ? fileURLToPath(params.textDocument.uri) : undefined;
  if (method === "initialize") { root = fileURLToPath(params.rootUri); return send({ id, result: { capabilities: { diagnosticProvider: { interFileDependencies: true, workspaceDiagnostics: false } } } }); }
  if (method === "textDocument/didOpen") return void open.set(file, { text: params.textDocument.text, version: params.textDocument.version });
  if (method === "textDocument/didChange") return void open.set(file, { text: params.contentChanges.at(-1).text, version: params.textDocument.version });
  if (method === "textDocument/didClose") return void open.delete(file);
  if (method === "textDocument/diagnostic") {
    const items = [...service.getSyntacticDiagnostics(file), ...service.getSemanticDiagnostics(file)].map(one => {
      const { line, character } = one.file.getLineAndCharacterOfPosition(one.start);
      return { severity: 1, code: one.code, message: ts.flattenDiagnosticMessageText(one.messageText, "\n"), range: { start: { line, character }, end: { line, character } } };
    });
    const say = () => send({ id, result: { kind: "full", items } });
    return void (slow ? line = line.then(() => calledOff.has(id) ? undefined : new Promise(resolve => setTimeout(() => { say(); resolve(); }, slow))) : say());
  }
  if (method === "$/cancelRequest") return void calledOff.add(params.id);
  if (method === "textDocument/definition" || method === "textDocument/references") return void (line = line.then(() => {
    const place = ts.getPositionOfLineAndCharacter(service.getProgram().getSourceFile(file), params.position.line, params.position.character);
    send({ id, result: method.endsWith("definition") ? (service.getDefinitionAtPosition(file, place) ?? []).map(at) : [] });
  }));
  if (method === "exit") process.exit(0);
  if (id !== undefined) send(method === "shutdown" ? { id, result: null } : { id, error: { code: -32601, message: method } });
};
process.stdin.on("data", chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const end = buffer.indexOf("\r\n\r\n"), length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, end < 0 ? 0 : end).toString("ascii"))?.[1]);
    if (end < 0 || buffer.length < end + 4 + length) return;
    const message = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString("utf8"));
    buffer = buffer.subarray(end + 4 + length);
    answer(message);
  }
});
