// W2-10-E: no test process may load a package both from its source and from its build (two copies of one package in one
// process make a test pass or fail for the wrong reason). An absolute refusal in scripts/check-health-gates.mjs.
// Child fixtures that no test imports remain separate process entries. Dynamic imports without a literal target and a fixture
// that a test both imports and spawns remain graph limitations. The graph is shared with scripts/test-imports.mjs, which plans
// and rewrites the imports (`--report`, `--check --chains`).
import { createGraph, isProcessFile, splitCounts } from "../test-imports/graph.mjs";

const short = (name) => name.replace("@molis-ai/molis-work-", "");

/** One line per test process that loads a package from both its source and its build; empty when there is none. */
export function testImportSplitProblems(snapshot) {
  if (!snapshot.files.some(isProcessFile)) return [];
  const graph = createGraph(snapshot);
  const counts = splitCounts(graph.analyze());
  return Object.entries(counts).filter(([, count]) => count > 0).map(([file, count]) => {
    const chains = graph.chains(file).map(entry => `${short(entry.pkg)}: source via ${entry.src.join(" → ")}; build via ${entry.dist.join(" → ")}`);
    return `${file} loads ${count} packages from both source and build (node scripts/test-imports.mjs --report plans the fix). ${chains.join(" | ")}`;
  });
}
