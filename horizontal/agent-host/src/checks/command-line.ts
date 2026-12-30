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

/** The variable older hooks of Claude Code read the file from. */
const OLD_VARIABLE = /\$\{?CLAUDE_FILE_PATHS\b/u;
const namesFile = (check: Pick<AgentCheck, "command" | "pace" | "when">) => check.when === "after-changes" && check.pace === "file" && (check.command.includes(FILE_PLACEHOLDER) || OLD_VARIABLE.test(check.command));

/** The program and arguments of one check. The same for every file and every round, so what the person allowed is this and nothing near it. */
export function checkProgram(check: Pick<AgentCheck, "command" | "pace" | "when">): { readonly executable: "bash"; readonly argv: readonly string[] } {
  const root = `export CLAUDE_PROJECT_DIR="$PWD"`;
  return { executable: "bash", argv: ["-c", namesFile(check)
    ? `${root}\nIFS= read -r -d '' MOLIS_FILE\n${OLD_VARIABLE.test(check.command) ? "export CLAUDE_FILE_PATHS=\"$MOLIS_FILE\"\n" : ""}${withFileVariable(check.command)}`
    : `${root}\n${check.command}`] };
}

/** What a check reads: the file's own name first where the command asks for it, then the facts as Claude Code's hooks get them. */
export function checkInput(check: Pick<AgentCheck, "command" | "pace" | "when">, facts: Readonly<Record<string, unknown>>, file: string | undefined): string {
  const name = file === undefined ? "" : file.startsWith("-") ? `./${file}` : file;
  return `${namesFile(check) ? `${name}\0` : ""}${JSON.stringify(facts)}\n`;
}

/**
 * The command lines of programs that run a script, as those programs define them: which options take the next word, and which of these name code
 * that runs too. `inline`: the code is in the command itself; `looks`: what follows is only looked at or tested, and has to stay the AI's to put right.
 */
const INTERPRETERS: Readonly<Record<string, { readonly takes?: readonly string[]; readonly loads?: readonly string[]; readonly inline?: readonly string[]; readonly looks?: readonly string[] }>> = (() => {
  const shell = { takes: ["-o", "+o", "-O", "+O"], loads: ["--rcfile", "--init-file"], inline: ["-c"] };
  const node = { takes: ["-C", "--conditions", "--env-file", "--test-reporter", "--test-name-pattern", "--tsconfig", "-P", "--project"], loads: ["--import", "-r", "--require", "--loader", "--experimental-loader"], inline: ["-e", "--eval", "-p", "--print"], looks: ["--test"] };
  const python = { takes: ["-W", "-X"], inline: ["-c", "-m"] }, perl = { takes: ["-I", "-M"], inline: ["-e", "-E"] };
  return { bash: shell, sh: shell, zsh: shell, dash: shell, ksh: shell, fish: { inline: ["-c"] }, node, tsx: node, "ts-node": node, bun: { ...node, looks: ["test", "build", "install", "add", "pm", "outdated"] },
    deno: { takes: ["-c", "--config"], inline: ["eval"], looks: ["check", "lint", "fmt", "test", "bench", "doc", "info", "cache", "compile", "bundle", "task"] },
    python, python3: python, ruby: { takes: ["-I"], loads: ["-r"], inline: ["-e"] }, perl, php: { takes: ["-c", "-d"], inline: ["-r"] }, source: {}, ".": {} };
})();
/** Words that stand before a command and run it. */
const KEYWORDS: ReadonlySet<string> = new Set(["then", "do", "else", "elif", "if", "while", "until", "!", "{"]);
const WRAPPERS: ReadonlySet<string> = new Set(["exec", "command", "env", "time", "nohup", "nice", "sudo", "xargs", "eval", "timeout", "gtimeout", "stdbuf", "setsid", "caffeinate", "npx", "bunx"]);
const RUNNER_WORDS: Readonly<Record<string, readonly string[]>> = { pnpm: ["exec", "dlx"], npm: ["exec"], yarn: ["exec", "dlx"], uv: ["run"], poetry: ["run"], bundle: ["exec"], bun: ["x"] };
const PACKAGE_RUNNERS: ReadonlySet<string> = new Set(["npm", "pnpm", "yarn", "bun", "npx", "bunx"]);
const ASSIGNS = /^[A-Za-z_][A-Za-z0-9_]*=/u;

/** A shell line as simple commands of plain words: quotes taken off, the project's folder resolved, what is substituted a command of its own. */
function simpleCommands(command: string): string[][] {
  const lines: string[][] = [[]], around: (string | undefined)[] = [];
  let word: string | undefined, quote: string | undefined;
  const source = command.replace(/\$\{?(?:CLAUDE_PROJECT_DIR|PWD)\}?|\$\(\s*git rev-parse --show-toplevel\s*\)/gu, ".");
  const push = () => { if (word !== undefined) lines.at(-1)!.push(word); word = undefined; }, next = () => { push(); lines.push([]); };
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at]!;
    if (quote === "\"" && char === "$" && source[at + 1] === "(") { around.push(quote); quote = undefined; next(); at += 1; continue; }
    if (quote) { if (char === quote) quote = undefined; else if (char === "\\" && quote === "\"") { word = (word ?? "") + (source[at + 1] ?? ""); at += 1; } else word = (word ?? "") + char; continue; }
    if (char === "'" || char === "\"") { quote = char; word ??= ""; }
    else if (char === "\\") { word = (word ?? "") + (source[at + 1] ?? ""); at += 1; }
    else if (char === "#" && word === undefined) { const end = source.indexOf("\n", at); next(); if (end < 0) break; at = end; }
    else if (/\s/u.test(char)) { if (char === "\n") next(); else push(); }
    else if (char === "(") { around.push(undefined); next(); }
    else if (char === ")") { next(); quote = around.pop(); }
    else if (";|&`".includes(char)) next();
    else word = (word ?? "") + char;
  }
  push();
  return lines.filter(words => words.length);
}

/** What a simple command really starts, past the words that only stand before it. */
function started(words: readonly string[]): readonly string[] {
  let rest = words;
  for (;;) {
    const at = rest.findIndex(word => !ASSIGNS.test(word));
    if (at < 0) return [];
    rest = rest.slice(at);
    const program = basename(rest[0]!), runs = Object.hasOwn(RUNNER_WORDS, program) && RUNNER_WORDS[program]!.includes(rest[1] ?? "");
    if (KEYWORDS.has(rest[0]!)) { rest = rest.slice(1); continue; }
    if (!runs && !WRAPPERS.has(program)) return rest;
    // Its own options, and a number or a time one of them takes, are no command.
    const own = rest.slice(runs ? 2 : 1), first = own.findIndex(word => !word.startsWith("-") && !/^\d+(?:\.\d+)?[smhd]?$/u.test(word));
    if (first < 0) return [];
    rest = own.slice(first);
  }
}

/** Reads as the place of a file, not as a program's or an option's name. */
const isPlace = (word: string) => word.includes("/") || /\.[A-Za-z0-9]+$/u.test(word);

/** The words of a command that name the scripts it runs, each with the folders it may be meant from. `there`: whether a word is a file from one of those. */
function scriptWords(command: string, there: (word: string, from: readonly string[]) => boolean): { readonly word: string; readonly from: readonly string[] }[] {
  const found: { word: string; from: readonly string[] }[] = [];
  // Where a `cd` leads, and the folder it started in: a group of its own ends where it began, and which one holds is not worked out here.
  let from: readonly string[] = ["."];
  for (const words of simpleCommands(command)) {
    const [program, ...args] = started(words);
    if (program === undefined) continue;
    const name = basename(program);
    if (name === "cd" || name === "pushd") { const to = args.find(word => !word.startsWith("-")); if (to) from = [...new Set([...from.map(one => isAbsolute(to) ? to : join(one, to)), "."])]; continue; }
    if (!Object.hasOwn(INTERPRETERS, name)) { if (program.includes("/")) found.push({ word: program, from }); continue; }
    const { takes = [], loads = [], inline = [], looks = [] } = INTERPRETERS[name]!, shell = inline.includes("-c") && name.endsWith("sh");
    let looked = false;
    for (let at = 0; at < args.length; at += 1) {
      const word = args[at]!, cut = word.indexOf("="), option = word.startsWith("--") && cut > 0 ? word.slice(0, cut) : word;
      // A shell takes its short options in one word, so `-lc` and `-ec` give it a command as `-c` does.
      if (shell && /^-[A-Za-z]*c[A-Za-z]*$/u.test(word)) { if (args[at + 1] !== undefined) found.push(...scriptWords(args[at + 1]!, there)); break; }
      if (inline.includes(option)) break;
      if (looks.includes(word)) { looked = true; continue; }
      if (loads.includes(option)) { const code = option === word ? args[at += 1] : word.slice(cut + 1); if (code !== undefined && isPlace(code)) found.push({ word: code, from }); continue; }
      if (takes.includes(option)) { if (option === word) at += 1; continue; }
      if (word.startsWith("-") || word.startsWith("+")) continue;
      // An option nobody here knows may take the word after it: only one that is a file, or reads as one, is the script.
      if (!there(word, from) && !isPlace(word)) continue;
      if (looked) continue;
      found.push({ word, from });
      break;
    }
  }
  return found;
}

const insideOf = (root: string, real: string) => { const path = relative(root, real); return path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path) ? path.split(sep).join("/") : undefined; };

const isFile = (path: string) => { try { return statSync(path).isFile(); } catch { return false; } };
/** Each script the command names, as the places it may be at: where it is a file, that; where it is none, all of them. */
function scriptPlaces(command: string, root: string): { readonly word: string; readonly at: readonly string[]; readonly there: boolean }[] {
  const places = (word: string, from: readonly string[]) => [...new Set(from.map(one => resolve(root, one, word)))];
  return scriptWords(command, (word, from) => places(word, from).some(isFile)).map(({ word, from }) => {
    const all = places(word, from), files = all.filter(isFile);
    return files.length ? { word, at: files, there: true } : { word, at: all, there: false };
  });
}

/** The folder's own files the command names as scripts, by their real place in it. */
export async function namedScripts(command: string, folder: string, limit: number): Promise<AgentCheckScript[]> {
  const root = await realpath(folder).catch(() => undefined), found = new Map<string, AgentCheckScript>();
  if (!root) return [];
  for (const { at } of scriptPlaces(command, root)) for (const place of at) {
    const real = await realpath(place).catch(() => undefined), path = real && insideOf(root, real);
    if (!real || !path || found.has(path) || !(await stat(real)).isFile()) continue;
    const text = await readFile(real, "utf8");
    found.set(path, { path, text: text.slice(0, limit), ...(text.length > limit ? { omitted: text.length - limit } : {}) });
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
  return [...new Set(scriptPlaces(command, root).flatMap(({ word, at, there }) => at.flatMap(place => {
    const real = there ? realpathSync(place) : PLAIN_PATH.test(word) ? placeToBe(place) : undefined;
    return real && insideOf(root, real) ? [real] : [];
  })))];
}

/** Whether what the command does is written in the folder's `package.json`, which a round may change. */
export const runsPackageScript = (command: string): boolean => simpleCommands(command).some(words => { const at = words.findIndex(word => !ASSIGNS.test(word) && !KEYWORDS.has(word)); return [words[at], started(words)[0]].some(word => word !== undefined && PACKAGE_RUNNERS.has(basename(word))); });
