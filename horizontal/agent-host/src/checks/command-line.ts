import { realpath, readFile, stat } from "node:fs/promises";
import { realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AgentCheck, AgentCheckScript } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * How a check's command is started (115-3). It is given to `bash` as the person or the repository wrote it; what it looks at arrives on its
 * standard input and never as part of the command, so a file's name cannot change what runs.
 */

export const FILE_PLACEHOLDER = "{file}";

/** `{file}` as the shell variable that holds the name, kept one word however the writer quoted it. A `$(…)` inside quotes starts out unquoted again. */
function withFileVariable(command: string): string {
  let out = "", quote: "'" | "\"" | undefined;
  const around: (typeof quote)[] = [];
  for (let at = 0; at < command.length; at += 1) {
    if (command.startsWith(FILE_PLACEHOLDER, at)) {
      out += quote === "'" ? `'"$MOLIS_FILE"'` : quote === "\"" ? "$MOLIS_FILE" : `"$MOLIS_FILE"`;
      at += FILE_PLACEHOLDER.length - 1;
      continue;
    }
    const char = command[at]!;
    if (char === "\\" && quote !== "'") { out += char + (command[at + 1] ?? ""); at += 1; continue; }
    if (char === "#" && quote === undefined && /^$|[\s;|&()]$/u.test(out)) { const end = command.indexOf("\n", at), rest = command.slice(at, end < 0 ? undefined : end); out += rest; at += rest.length - 1; continue; }
    if (char === "(" && (quote === undefined || quote === "\"" && command[at - 1] === "$")) { around.push(quote); quote = undefined; }
    else if (char === ")" && quote === undefined && around.length) quote = around.pop();
    else if (char === "'" && quote !== "\"" || char === "\"" && quote !== "'") quote = quote === undefined ? char : undefined;
    out += char;
  }
  return out;
}

const namesFile = (check: Pick<AgentCheck, "command" | "pace" | "when">) => check.when === "after-changes" && check.pace === "file" && check.command.includes(FILE_PLACEHOLDER);

/** The program and arguments of one check. The same for every file and every round, so what the person allowed is this and nothing near it. */
export function checkProgram(check: Pick<AgentCheck, "command" | "pace" | "when">): { readonly executable: "bash"; readonly argv: readonly string[] } {
  const root = `export CLAUDE_PROJECT_DIR="$PWD"`;
  return { executable: "bash", argv: ["-c", namesFile(check)
    ? `${root}\nIFS= read -r -d '' MOLIS_FILE\n${withFileVariable(check.command)}`
    : `${root}\n${check.command}`] };
}

/** What a check reads: the file's own name first where the command asks for it, then the facts as Claude Code's hooks get them. */
export function checkInput(check: Pick<AgentCheck, "command" | "pace" | "when">, facts: Readonly<Record<string, unknown>>, file: string | undefined): string {
  const name = file === undefined ? "" : file.startsWith("-") ? `./${file}` : file;
  return `${namesFile(check) ? `${name}\0` : ""}${JSON.stringify(facts)}\n`;
}

/** Programs whose first plain argument is the script they run. Only ever makes more read-only. */
const INTERPRETERS: ReadonlySet<string> = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "node", "bun", "deno", "tsx", "ts-node", "python", "python3", "ruby", "perl", "php", "source", "."]);
/** Words of an interpreter's own that come before the script. */
const RUN_WORDS: ReadonlySet<string> = new Set(["run"]);
const PACKAGE_RUNNERS: ReadonlySet<string> = new Set(["npm", "pnpm", "yarn", "bun", "npx", "bunx"]);

/** A shell line as simple commands of plain words: quotes taken off, the project's folder resolved, anything computed left out as an unknown word. */
function simpleCommands(command: string): string[][] {
  const lines: string[][] = [[]];
  let word: string | undefined, quote: string | undefined;
  const source = command.replace(/\$\{?(?:CLAUDE_PROJECT_DIR|PWD)\}?/gu, ".");
  const push = () => { if (word !== undefined) lines.at(-1)!.push(word); word = undefined; };
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at]!;
    if (quote) { if (char === quote) quote = undefined; else word = (word ?? "") + char; continue; }
    if (char === "'" || char === "\"") { quote = char; word ??= ""; }
    else if (char === "\\") { word = (word ?? "") + (source[at + 1] ?? ""); at += 1; }
    else if (/\s/u.test(char)) { push(); if (char === "\n") lines.push([]); }
    else if (";|&()".includes(char)) { push(); lines.push([]); }
    else word = (word ?? "") + char;
  }
  push();
  return lines.filter(words => words.length);
}

/** The words of a command that name the script it runs: the program itself where it is a path, or what an interpreter is given first. */
function scriptWords(command: string): string[] {
  return simpleCommands(command).flatMap(words => {
    const at = words.findIndex(word => !/^[A-Za-z_][A-Za-z0-9_]*=/u.test(word));
    const program = words[at];
    if (program === undefined) return [];
    if (program.includes("/") && !INTERPRETERS.has(basename(program))) return [program];
    if (!INTERPRETERS.has(basename(program))) return [];
    const script = words.slice(at + 1).find(word => !word.startsWith("-") && !RUN_WORDS.has(word));
    return script === undefined ? [] : [script];
  });
}

const insideOf = (root: string, real: string) => { const path = relative(root, real); return path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path) ? path.split(sep).join("/") : undefined; };

/** The folder's own files the command names as scripts, by their real place in it. */
export async function namedScripts(command: string, folder: string, limit: number): Promise<AgentCheckScript[]> {
  const root = await realpath(folder).catch(() => undefined), found = new Map<string, AgentCheckScript>();
  if (!root) return [];
  for (const word of scriptWords(command)) {
    const real = await realpath(resolve(root, word)).catch(() => undefined), path = real && insideOf(root, real);
    if (!real || !path || found.has(path) || !(await stat(real)).isFile()) continue;
    found.set(path, { path, text: (await readFile(real, "utf8")).slice(0, limit) });
  }
  return [...found.values()];
}

/** A word that reads as a file's place and nothing else: only such a one is kept from an AI before the file is there. */
const PLAIN_PATH = /^(?:\.{0,2}\/)?[\p{L}\p{N}_@+.-]+(?:\/[\p{L}\p{N}_@+.-]+)*$/u;
/** Where a file that is not there would be made: the last folder on the way that is there, by its real place, and the rest as written. */
function placeToBe(path: string): string {
  const above = dirname(path);
  if (above === path) return path;
  try { return join(realpathSync(above), basename(path)); } catch { return join(placeToBe(above), basename(path)); }
}

/** The same places, asked for right before a write or a command: it is answered in one tick. One that is missing counts too, or an AI could write what the check then runs. */
export function scriptPathsNow(command: string, folder: string): string[] {
  let root: string;
  try { root = realpathSync(folder); } catch { return []; }
  return scriptWords(command).flatMap(word => {
    const wanted = resolve(root, word);
    let real: string | undefined;
    try { real = realpathSync(wanted); if (!statSync(real).isFile()) return []; } catch { real = PLAIN_PATH.test(word) ? placeToBe(wanted) : undefined; }
    return real && insideOf(root, real) ? [real] : [];
  });
}

/** Whether what the command does is written in the folder's `package.json`, which a round may change. */
export const runsPackageScript = (command: string): boolean => simpleCommands(command).some(words => PACKAGE_RUNNERS.has(basename(words.find(word => !/^[A-Za-z_][A-Za-z0-9_]*=/u.test(word)) ?? "")));
