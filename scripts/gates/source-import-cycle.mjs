// The files of one package may not import each other in a circle (62-4B-2b): files in a circle cannot be moved to another package one by one,
// and which of them is evaluated first depends on who asked. Only what runs at load counts: an `import type`, or an import that names only
// types with the `type` word, is gone from the JavaScript, and an `import()` runs later.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

function sourceFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const child = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === "dist" ? [] : sourceFiles(child);
    return /\.tsx?$/u.test(entry.name) && !entry.name.endsWith(".d.ts") ? [child] : [];
  });
}

/** The relative modules a file loads, as written. */
function loadedModules(file) {
  const tree = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  return tree.statements.flatMap(statement => {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) return [];
    const from = statement.moduleSpecifier;
    if (!from || !ts.isStringLiteral(from) || !from.text.startsWith(".")) return [];
    if (ts.isExportDeclaration(statement)) {
      const names = statement.exportClause && ts.isNamedExports(statement.exportClause) ? statement.exportClause.elements : undefined;
      return statement.isTypeOnly || (names?.length && names.every(item => item.isTypeOnly)) ? [] : [from.text];
    }
    const clause = statement.importClause;
    if (!clause) return [from.text];
    if (clause.isTypeOnly) return [];
    const names = clause.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : undefined;
    return !clause.name && names?.length && names.every(item => item.isTypeOnly) ? [] : [from.text];
  });
}

/** What is left once every file that is not in a circle, nor between two, has been taken out. */
function circularFiles(graph) {
  const left = new Map([...graph].map(([file, targets]) => [file, new Set(targets)]));
  for (let changed = true; changed;) {
    changed = false;
    const loaded = new Set([...left.values()].flatMap(targets => [...targets]));
    for (const [file, targets] of left) {
      for (const target of targets) if (!left.has(target)) targets.delete(target);
      if (targets.size && loaded.has(file)) continue;
      left.delete(file);
      changed = true;
    }
  }
  return left;
}

/** The shortest circle through `start`, or undefined when it only lies between circles. */
function shortestCircle(graph, start) {
  const before = new Map([[start, undefined]]), queue = [start];
  for (const file of queue) {
    for (const target of graph.get(file)) {
      if (target === start) {
        const circle = [start];
        for (let at = file; at !== undefined; at = before.get(at)) circle.unshift(at);
        return circle;
      }
      if (!before.has(target)) { before.set(target, file); queue.push(target); }
    }
  }
  return undefined;
}

export function sourceImportCycleProblems(repositoryRoot, packageSource) {
  const directory = path.join(repositoryRoot, packageSource);
  if (!fs.existsSync(directory)) return [`[source-import-cycle] ${packageSource} is not there: point the check at where its files went`];
  const files = new Set(sourceFiles(directory)), graph = new Map();
  for (const file of files) {
    graph.set(file, loadedModules(file).map(specifier => path.resolve(path.dirname(file), specifier).replace(/\.js$/u, ".ts"))
      .flatMap(target => files.has(target) ? [target] : files.has(target + "x") ? [target + "x"] : []));
  }
  const left = circularFiles(graph);
  if (!left.size) return [];
  const circle = [...left.keys()].map(file => shortestCircle(left, file)).filter(Boolean).sort((a, b) => a.length - b.length)[0];
  return [`[source-import-cycle] ${circle.map(file => path.relative(repositoryRoot, file).split(path.sep).join("/")).join(" -> ")}`
    + ` (${left.size} files of ${packageSource} in or between circles): move what both sides need into a file of its own, import only its type, or let the code that puts them together pass it in`];
}
