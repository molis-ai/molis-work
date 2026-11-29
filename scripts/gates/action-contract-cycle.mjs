// Only the public action contract must stay outside static runtime cycles (architecture-convergence AC-07).
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

export function actionContractCycleProblems(root) {
  const dir = path.join(root, "packages/contracts");
  const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
  const { options: configured } = ts.getParsedCommandLineOfConfigFile(path.join(dir, "tsconfig.json"), {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic(diagnostic) { throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")); },
  });
  // Resolve package self-references to source without depending on a previous build's dist.
  const paths = {};
  for (const [subpath, target] of Object.entries(manifest.exports)) {
    const runtime = typeof target === "string" ? target : target.import;
    if (!runtime?.startsWith("./dist/") || !runtime.endsWith(".js")) continue;
    paths[manifest.name + subpath.slice(1)] = [path.join(dir, runtime.replace("./dist/", "src/").replace(/\.js$/u, ".ts"))];
  }
  const entry = paths[manifest.name + "/platform/actions"][0];
  const options = { ...configured, paths, declaration: false, declarationMap: false, sourceMap: false, noEmitOnError: false };
  const program = ts.createProgram([entry], options);
  const cache = ts.createModuleResolutionCache(dir, ts.sys.useCaseSensitiveFileNames ? file => file : file => file.toLowerCase(), options);

  const parent = new Map([[entry, null]]);
  const queue = [entry];
  for (const file of queue) {
    // Use the compiler's JavaScript: an unmarked re-export of an interface can only be erased after resolving its symbol.
    let javascript;
    const source = program.getSourceFile(file);
    if (!source) throw new Error("Missing action contract source: " + file);
    program.emit(source, (output, content) => { if (/\.[cm]?js$/u.test(output)) javascript = content; });
    if (javascript === undefined) throw new Error("No JavaScript emitted for " + file);
    const tree = ts.createSourceFile(file + ".js", javascript, ts.ScriptTarget.Latest);
    for (const statement of tree.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      const specifier = statement.moduleSpecifier;
      if (!specifier || !ts.isStringLiteral(specifier)) continue;
      const target = ts.resolveModuleName(specifier.text, file, options, ts.sys, cache).resolvedModule?.resolvedFileName;
      if (!target || !target.startsWith(dir + path.sep) || !program.getSourceFile(target) || program.getSourceFile(target).isDeclarationFile) continue;
      if (target === entry) {
        const cycle = [entry];
        for (let at = file; at !== null; at = parent.get(at)) cycle.push(at);
        return ["[action-contract-cycle] " + cycle.reverse().map(item => path.relative(root, item)).join(" -> ")];
      }
      if (!parent.has(target)) { parent.set(target, file); queue.push(target); }
    }
  }
  return [];
}
