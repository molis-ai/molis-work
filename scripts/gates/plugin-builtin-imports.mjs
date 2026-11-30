// 109-2 (user 2026-11-28, specs/unified-partition-plugins/git-plugin-contract-design.md §4): the plugins that work on a
// repository run in the Host's process, so "start processes only through the platform's restricted execution service" and
// "Git writes the user's repository only through the reviewed writes" hold only if their code cannot reach the Node built-ins.
// (a) Git, Coding and Diff never import child_process; (b) Git never imports fs, fs/promises or module. No exception list.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { extractImportSpecifiers } from "@molis-ai/molis-work-test-kit";
import { CODE_FILE, walkFiles } from "../script-paths.mjs";

const PROCESS_BUILTINS = new Set(["child_process"]);
const FILE_BUILTINS = new Set(["fs", "fs/promises", "module"]);

/** Which built-ins each package directory may not import, and why (the finding names the rule). */
export const PLUGIN_BUILTIN_RULES = [
  { directory: "plugins/native/git", banned: PROCESS_BUILTINS, rule: "a", why: "start processes only through the platform's restricted execution service" },
  { directory: "plugins/native/coding", banned: PROCESS_BUILTINS, rule: "a", why: "start processes only through the platform's restricted execution service" },
  { directory: "plugins/native/diff", banned: PROCESS_BUILTINS, rule: "a", why: "start processes only through the platform's restricted execution service" },
  { directory: "plugins/native/git", banned: FILE_BUILTINS, rule: "b", why: "write through the platform's reviewed writes and private storage, and import bundled text as a module" },
];

/** `process.getBuiltinModule("fs")` loads a built-in without an import (Node 22.3+). */
const GET_BUILTIN = /\bgetBuiltinModule\s*\(\s*["'`]([^"'`$]+)["'`]/gu;
/** A computed specifier the extraction cannot read: `import(\`node:${name}\`)`, `require(\`${name}\`)`. */
const COMPUTED_LOAD = /\b(?:import|require)\s*\(\s*`([^`]*\$\{[^`]*)`/gu;

const builtinName = (specifier) => specifier.startsWith("node:") ? specifier.slice("node:".length) : specifier;

function sources(repositoryRoot) {
  const directories = [...new Set(PLUGIN_BUILTIN_RULES.map((rule) => rule.directory))]
    .filter((directory) => existsSync(path.join(repositoryRoot, directory)));
  return walkFiles(repositoryRoot, directories, (file) => CODE_FILE.test(file))
    .map((file) => ({ file, source: readFileSync(path.join(repositoryRoot, file), "utf8") }));
}

/**
 * Every static `import`/`export … from`, dynamic `import()`, `require` and `process.getBuiltinModule` of a banned built-in
 * in the package directories above (source, tests and tooling alike; `dist` and dependencies are not walked), and every
 * computed `import()`/`require` there. `overrides.files` replaces the walk for the gate's self-test.
 */
export function checkPluginBuiltinImports(repositoryRoot, overrides = {}) {
  const files = overrides.files ?? sources(repositoryRoot);
  const errors = [];
  for (const { file, source } of files) {
    const rules = PLUGIN_BUILTIN_RULES.filter((rule) => file.startsWith(`${rule.directory}/`));
    if (rules.length === 0) continue;
    const loaded = [...extractImportSpecifiers(source), ...[...source.matchAll(GET_BUILTIN)].map((match) => match[1])];
    for (const specifier of loaded) {
      for (const rule of rules) {
        if (!rule.banned.has(builtinName(specifier))) continue;
        errors.push(`${file}: ${rule.directory} may not import ${specifier} (109-2 ${rule.rule}: ${rule.why})`);
      }
    }
    for (const match of source.matchAll(COMPUTED_LOAD)) {
      errors.push(`${file}: ${rules[0].directory} may not load a computed module \`${match[1]}\` (109-2: the built-in import ban must be readable)`);
    }
  }
  return errors;
}
