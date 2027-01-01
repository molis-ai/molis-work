import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/** Type-check a caller against the built declarations. The test runner strips types. */
export function typeErrors(stem: string, source: string): string[] {
  const file = fileURLToPath(new URL(`./${stem}.virtual.ts`, import.meta.url));
  const options: ts.CompilerOptions = { noEmit: true, strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: ["node"],
    typeRoots: [fileURLToPath(new URL("../node_modules/@types", import.meta.url))] };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...rest) => name === file ? ts.createSourceFile(file, source, rest[0], true) : read(name, ...rest);
  return ts.getPreEmitDiagnostics(ts.createProgram([file], options, host))
    .filter(diagnostic => !diagnostic.file || diagnostic.file.fileName === file)
    .map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, " "));
}

export const EXACT = "type Exact<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;";

/** Check a disk fixture under NodeNext, including diagnostics outside the marked file. */
export function assertMarkedRejections(name: string): string[] {
  const file = fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
  const lines = readFileSync(file, "utf8").split("\n");
  const program = ts.createProgram([file], { noEmit: true, strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, lib: ["lib.es2022.d.ts"], types: ["node"], skipLibCheck: true });
  const errors = new Map<number, string[]>();
  for (const diagnostic of ts.getPreEmitDiagnostics(program)) {
    assert.equal(diagnostic.file?.fileName, file, `an error outside the fixture: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`);
    const line = diagnostic.file!.getLineAndCharacterOfPosition(diagnostic.start!).line;
    errors.set(line, [...(errors.get(line) ?? []), ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")]);
  }
  const expected = lines.flatMap((text, line) => {
    const reason = /\/\/ rejects: (.+)$/u.exec(text)?.[1];
    return reason ? [{ line, reason }] : [];
  });
  // A rejection that compiles is a let-through; an error on another line means an accepted case is refused (a false alarm, or a typo).
  assert.deepEqual([...errors.keys()].filter(line => !expected.some(item => item.line === line)).map(line => `${line + 1}: ${errors.get(line)!.join(" | ")}`), [], "lines refused that should compile");
  const wrong = expected.filter(({ line, reason }) => !errors.get(line)?.some(message => message.includes(reason)))
    .map(({ line, reason }) => `${line + 1}: wanted "${reason}", got ${JSON.stringify(errors.get(line) ?? "no error")}`);
  assert.deepEqual(wrong, [], "lines that should be refused for the named reason");
  return expected.map(item => item.reason);
}
