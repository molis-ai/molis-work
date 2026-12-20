/**
 * Whether a round's directory can be understood (Coding A4, CLS-01～03, decision 51): which languages it uses and whether the program
 * that understands each is here. It is checked once when the round starts and recorded with it, so the person sees before any review
 * which file types will be checked and which will not. Nothing is downloaded or started here: a program is either on this machine (an
 * absolute path or a name on PATH) or complete in this Home's own tools folder; anything else is `missing`, and that language is
 * "not checked" this round, never "no errors".
 */

import { accessSync, constants, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import type { AgentRunCodeIntelligence } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { LanguageServerSpec } from "./lsp-client.js";
import { installedTool } from "./tool-fetcher.js";

/** R8 catalog data: a file at the top of a directory that says which language it is written in, as the extension its server is found by. */
const MARKERS: Readonly<Record<string, string>> = {
  "tsconfig.json": ".ts", "jsconfig.json": ".js", "package.json": ".js",
  "pyproject.toml": ".py", "setup.py": ".py", "requirements.txt": ".py", "Pipfile": ".py",
  "Cargo.toml": ".rs", "go.mod": ".go",
};
/** R8 catalog data: conventional source directories; only the top of each is read, so a large tree costs a few directory listings. */
const SOURCE_DIRECTORIES = ["", "src", "lib", "app", "cmd", "pkg"] as const;

function executable(file: string): boolean {
  try { accessSync(file, constants.X_OK); return statSync(file).isFile(); }
  catch { return false; }
}

/**
 * How a program name becomes a file on this machine: an absolute path names itself, a bare name is looked up on the absolute entries of
 * the search path (C-06). The Host hands it in (`resolveLocalExecutable`); null when there is no such program.
 */
export type FindProgram = (name: string) => string | null;

/** The extensions the directory's files and markers name, in the order first seen. */
async function extensionsIn(listFiles: (sub: string) => Promise<readonly string[]>): Promise<string[]> {
  const found = new Set<string>();
  for (const sub of SOURCE_DIRECTORIES) {
    for (const name of await listFiles(sub)) {
      const marker = sub === "" ? MARKERS[name] : undefined;
      if (marker !== undefined) found.add(marker);
      const extension = path.extname(name).toLowerCase();
      if (extension.length > 1) found.add(extension);
    }
  }
  return [...found];
}

/** R8 catalog data: the language a server's id names, with React variants under their language: one row per language the person knows. */
const languageOf = (spec: LanguageServerSpec, extension: string) => (spec.languageId ?? extension.slice(1)).replace(/react$/u, "");

export async function codeIntelligenceReadiness(input: {
  readonly servers: readonly LanguageServerSpec[];
  readonly tools?: { readonly root: string; readonly registry?: string };
  readonly findProgram: FindProgram;
} & ({ readonly rootPath: string } | { readonly listFiles: (sub: string) => Promise<readonly string[]> })): Promise<AgentRunCodeIntelligence> {
  const rows = new Map<string, LanguageServerSpec>();
  const listFiles = "listFiles" in input ? input.listFiles : async (sub: string) => {
    const entries = await readdir(path.join(input.rootPath, sub), { withFileTypes: true }).catch(() => []);
    return entries.filter(entry => entry.isFile()).map(entry => entry.name);
  };
  for (const extension of await extensionsIn(listFiles)) {
    const spec = input.servers.find(one => one.extensions.includes(extension));
    if (spec === undefined) continue;
    const language = languageOf(spec, extension);
    if (!rows.has(language)) rows.set(language, spec);
  }
  // R8 catalog data: TypeScript's server reads JavaScript too: a TypeScript project shows one row, not two for the same program.
  const typescript = rows.get("typescript"), javascript = rows.get("javascript");
  if (typescript !== undefined && javascript?.command === typescript.command) rows.delete("javascript");
  const languages: AgentRunCodeIntelligence["languages"] = [];
  // By language, so a round reads the same however the folder lists its files.
  for (const [language, spec] of [...rows].sort(([a], [b]) => compareCodeUnits(a, b))) {
    const found = await installedLanguageServer(spec, input.findProgram, input.tools);
    languages.push(found ? { language, command: spec.command, state: "ready", source: found.source } : { language, command: spec.command, state: "missing" });
  }
  return { languages };
}

/** Discovery is shared with the picker. This path never calls the installer. */
export async function installedLanguageServer(spec: LanguageServerSpec, findProgram: FindProgram, tools?: { root: string; registry?: string }) {
  const local = findProgram(spec.command);
  if (local) return { command: local, source: "this_machine" as const };
  const tool = spec.install && tools && await installedTool(spec.install, { toolsRoot: tools.root, registry: tools.registry }).catch(() => undefined);
  return tool && executable(tool) ? { command: tool, source: "tools" as const } : undefined;
}
