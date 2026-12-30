import { open, realpath } from "node:fs/promises";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AgentCheck, AgentCheckScript } from "@molis-ai/molis-work-contracts/services/agent-host";

/**
 * How a check's command is started (115-3). It is given to `bash` as the person or the repository wrote it; what it looks at arrives on its
 * standard input and never as part of the command, so a file's name cannot change what runs.
 */

export const FILE_PLACEHOLDER = "{file}";

type Quote = "'" | "\"" | undefined;
/** The command with what stands for the file's name replaced, told how it is quoted there. A `$(…)` inside quotes starts out unquoted again. */
function withFile(command: string, named: (quote: Quote) => string, older?: (quote: Quote, written: string) => string): string {
  let out = "", quote: Quote;
  const around: Quote[] = [];
  for (let at = 0; at < command.length; at += 1) {
    if (command.startsWith(FILE_PLACEHOLDER, at)) {
      out += named(quote);
      at += FILE_PLACEHOLDER.length - 1;
      continue;
    }
    const old = older && command[at] === "$" ? /^\$(?:CLAUDE_FILE_PATHS\b|\{CLAUDE_FILE_PATHS\b[^}]*\})/u.exec(command.slice(at, at + 200))?.[0] : undefined;
    if (old) { out += older!(quote, old); at += old.length - 1; continue; }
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
/** `{file}` as the shell variable that holds the name, kept one word however the writer quoted it. */
const withFileVariable = (command: string) => withFile(command, quote => quote === "'" ? `'"$MOLIS_FILE"'` : quote === "\"" ? "$MOLIS_FILE" : `"$MOLIS_FILE"`);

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
  return { bash: shell, sh: shell, zsh: shell, dash: shell, ksh: shell, fish: { inline: ["-c"] }, node, tsx: node, "ts-node": node, "vite-node": node, jiti: node, bun: { ...node, looks: ["test", "build", "install", "add", "pm", "outdated"] },
    deno: { takes: ["-c", "--config"], inline: ["eval"], looks: ["check", "lint", "fmt", "test", "bench", "doc", "info", "cache", "compile", "bundle", "task"] },
    go: { takes: ["-C", "-tags", "-ldflags", "-gcflags"], looks: ["build", "test", "vet", "fmt", "install", "generate", "get", "mod", "list", "doc", "tool", "env", "version", "work", "clean"] },
    python, ruby: { takes: ["-I"], loads: ["-r"], inline: ["-e"] }, perl, php: { takes: ["-c", "-d"], inline: ["-r"] }, source: {}, ".": {} };
})();
/** A program by the name it is known by: `tsx@4` as a package runner takes it, `python3.12` as it is installed. */
const programName = (word: string) => basename(word).replace(/(?<=.)@.*$/u, "").replace(/^(python|ruby|perl|php|node|bash)[\d.]+$/u, "$1");
const interpreter = (word: string) => { const name = programName(word); return Object.hasOwn(INTERPRETERS, name) ? { name, ...INTERPRETERS[name]! } : undefined; };
/** Words that stand before a command and run it. */
const KEYWORDS: ReadonlySet<string> = new Set(["then", "do", "else", "elif", "if", "while", "until", "!", "{"]);
/** Programs that run the command after them, each with its options that take the next word. */
const WRAPPERS: Readonly<Record<string, readonly string[]>> = { exec: ["-a"], command: [], env: ["-u", "-C", "--unset", "--chdir"], time: ["-f", "-o"], nohup: [], nice: ["-n"], sudo: ["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-U", "--user", "--group"],
  xargs: ["-I", "-J", "-L", "-n", "-P", "-s", "-d", "-a", "-E"], eval: [], timeout: ["-s", "-k", "--signal", "--kill-after"], gtimeout: ["-s", "-k", "--signal", "--kill-after"], stdbuf: ["-i", "-o", "-e"], setsid: [], caffeinate: ["-t", "-w"], corepack: [], "cross-env": [], dotenv: ["-e", "-c"] };
const PACKAGES = ["--filter", "-F", "--dir", "-C", "--prefix", "--workspace", "-w", "--cwd", "--package", "-p", "--config"];
/** Package managers and their like, each with the words after which a command stands and its options that take the next word. */
const RUNNERS: Readonly<Record<string, { readonly words: readonly string[]; readonly takes: readonly string[] }>> = {
  pnpm: { words: ["exec", "dlx"], takes: PACKAGES.filter(option => option !== "-w") }, npm: { words: ["exec", "x"], takes: PACKAGES }, yarn: { words: ["exec", "dlx"], takes: ["--cwd", "-p", "--package"] }, bun: { words: ["x"], takes: ["--cwd", "--filter", "-F"] }, npx: { words: [], takes: ["-p", "--package", "-w", "--workspace"] }, bunx: { words: [], takes: ["-p", "--package"] },
  uv: { words: ["run"], takes: ["--with", "--with-editable", "--with-requirements", "--python", "-p", "--group", "--only-group", "--extra", "--package", "--directory", "--project", "--env-file", "--index", "--index-url"] }, poetry: { words: ["run"], takes: ["-C", "--directory", "-P", "--project"] }, bundle: { words: ["exec"], takes: ["--gemfile"] } };
const PACKAGE_RUNNERS: ReadonlySet<string> = new Set(["npm", "pnpm", "yarn", "bun", "npx", "bunx"]);
const ASSIGNS = /^[A-Za-z_][A-Za-z0-9_]*=/u;

/** A shell line as simple commands of plain words: quotes taken off, the project's folder resolved, what is substituted a command of its own. */
function simpleCommands(command: string): string[][] {
  const lines: string[][] = [[]], around: (string | undefined)[] = [];
  let word: string | undefined, quote: string | undefined;
  const source = command.replace(/\$(?:CLAUDE_PROJECT_DIR|PWD)\b|\$\{(?:CLAUDE_PROJECT_DIR|PWD)(?::?[-=?+][^}]*)?\}|\$\(\s*git rev-parse --show-toplevel\s*\)/gu, ".");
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
    // What is read from a file or from the lines below is a word of its own: a shell given neither code nor a script runs that.
    else if (char === "<" && source[at + 1] !== "(") { push(); const here = source[at + 1] === "<"; lines.at(-1)!.push(here ? HERE : FROM); if (here) at += source[at + 2] === "<" ? 2 : 1; }
    else word = (word ?? "") + char;
  }
  push();
  return lines.filter(words => words.length);
}

/** The words from the first that is no option, nor the value of one of `takes`, nor a number or a time. */
function past(words: readonly string[], takes: readonly string[]): readonly string[] {
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at]!;
    if (takes.includes(word)) at += 1;
    else if (!word.startsWith("-") && !/^\d+(?:\.\d+)?[smhd]?$/u.test(word)) return words.slice(at);
  }
  return [];
}

/** What a simple command really starts, past the words that only stand before it. */
function started(words: readonly string[]): readonly string[] {
  let rest = words;
  for (;;) {
    const at = rest.findIndex(word => !ASSIGNS.test(word));
    if (at < 0) return [];
    rest = rest.slice(at);
    const program = programName(rest[0]!);
    if (KEYWORDS.has(rest[0]!)) { rest = rest.slice(1); continue; }
    if (Object.hasOwn(WRAPPERS, program)) { rest = past(rest.slice(1), WRAPPERS[program]!); continue; }
    if (!Object.hasOwn(RUNNERS, program)) return rest;
    const { words: before, takes } = RUNNERS[program]!, own = past(rest.slice(1), takes);
    if (!before.length || before.includes(own[0] ?? "")) {
      const after = before.length ? past(own.slice(1), takes) : own;
      // A file of its own is run by the language the runner is for.
      rest = program === "uv" && after[0]?.endsWith(".py") ? ["python", ...after] : after;
      if (!rest.length) return [];
      continue;
    }
    // `pnpm tsx …` starts what `pnpm exec tsx …` does; `bun x.ts` is a program of its own, and any other word is a script of `package.json`.
    if (own[0] !== undefined && interpreter(own[0]) && program !== "bun") { rest = own; continue; }
    return rest;
  }
}

/** Reads as the place of a file, not as a program's or an option's name. */
const isPlace = (word: string) => word.includes("/") || /\.[A-Za-z0-9]+$/u.test(word);
/** Marks of the two ways a command reads its input, among the words of a simple command: no word a person writes. */
const FROM = "\0<", HERE = "\0<<";

/** The words of a command that name the scripts it runs, each with the folders it may be meant from. `there`: whether a word is a file from one of those. */
function scriptWords(command: string, there: (word: string, from: readonly string[]) => boolean): { readonly word: string; readonly from: readonly string[] }[] {
  const found: { word: string; from: readonly string[] }[] = [];
  // Where a `cd` leads, and the folder it started in: a group of its own ends where it began, and which one holds is not worked out here.
  let from: readonly string[] = ["."];
  for (const words of simpleCommands(command)) {
    const [program, ...args] = started(words);
    if (program === undefined) continue;
    const name = programName(program), runs = interpreter(program);
    if (name === "cd" || name === "pushd") { const to = args.find(word => !word.startsWith("-")); if (to) from = [...new Set([...from.map(one => isAbsolute(to) ? to : join(one, to)), "."])]; continue; }
    if (!runs) { if (program.includes("/")) found.push({ word: program, from }); continue; }
    const { takes = [], loads = [], inline = [], looks = [] } = runs, shell = isShell(name);
    let looked = false;
    for (let at = 0; at < args.length; at += 1) {
      const word = args[at]!, cut = word.indexOf("="), option = word.startsWith("--") && cut > 0 ? word.slice(0, cut) : word;
      // A shell takes its short options in one word, so `-lc` and `-ec` give it a command as `-c` does.
      if (shell && /^-[A-Za-z]*c[A-Za-z]*$/u.test(word)) { if (args[at + 1] !== undefined) found.push(...scriptWords(args[at + 1]!, there)); break; }
      if (inline.includes(option)) break;
      if (looks.includes(word)) { looked = true; continue; }
      if (loads.includes(option)) { const code = option === word ? args[at += 1] : word.slice(cut + 1); if (code !== undefined && isPlace(code)) found.push({ word: code, from }); continue; }
      if (takes.includes(option)) { if (option === word) at += 1; continue; }
      if (word === HERE) break;
      if (word === FROM || word.startsWith("-") || word.startsWith("+")) continue;
      // An option nobody here knows may take the word after it: only one that is a file, or reads as one, is the script.
      if (!there(word, from) && !isPlace(word)) continue;
      if (looked) continue;
      found.push({ word, from });
      break;
    }
  }
  return found;
}

const isShell = (name: string) => name.endsWith("sh") && Object.hasOwn(INTERPRETERS, name);

/** Stands for the file's name wherever the outer shell would put it. */
const NAMED = "\0file";
/**
 * Whether the file's name would end up in code: in what `sh -c`, `eval` or `node -e` is given to run, or in what a shell reads to run. The name is
 * chosen by whoever makes the file, an AI among them, so such a check is refused rather than run (S-42).
 */
export function fileInCode(check: Pick<AgentCheck, "command" | "pace" | "when">): boolean {
  if (!namesFile(check)) return false;
  const inCode = (command: string): boolean => {
    const lines = simpleCommands(command);
    return lines.some(words => {
      const evaluated = words.findIndex(word => basename(word) === "eval");
      if (evaluated >= 0 && words.slice(evaluated + 1).some(word => word.includes(NAMED))) return true;
      const [program, ...args] = started(words), runs = program === undefined ? undefined : interpreter(program);
      if (!runs) return false;
      const { inline = [], takes = [], loads = [] } = runs, shell = isShell(runs.name);
      const code = args.findIndex(word => inline.includes(word) || shell && /^-[A-Za-z]*c[A-Za-z]*$/u.test(word));
      if (code >= 0) return (args[code + 1] ?? "").includes(NAMED) || shell && inCode(args[code + 1] ?? "");
      // Given no script it runs what it reads, which another command of the line may have put the name into.
      const script = args.some((word, at) => !word.startsWith("-") && !word.startsWith("+") && word !== HERE && !takes.includes(args[at - 1] ?? "") && !loads.includes(args[at - 1] ?? ""));
      return !script && command.includes(NAMED) || args.includes(HERE) && command.includes(NAMED);
    });
  };
  return inCode(withFile(check.command, () => NAMED, (quote, written) => quote === "'" ? written : NAMED));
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

/** The beginning of a text file and how much of it is left out, without taking the whole of a large one in. */
async function beginning(path: string, limit: number): Promise<Omit<AgentCheckScript, "path"> | undefined> {
  const file = await open(path);
  try {
    const { size } = await file.stat(), { bytesRead, buffer } = await file.read(Buffer.alloc(Math.min(size, limit * 4)), 0, Math.min(size, limit * 4), 0);
    const text = new TextDecoder().decode(buffer.subarray(0, bytesRead)), shown = text.slice(0, limit), omitted = text.length - shown.length + (size - bytesRead);
    return { text: shown, ...(omitted > 0 ? { omitted } : {}) };
  } finally { await file.close(); }
}

/** The folder's own files the command names as scripts, by their real place in it. */
export async function namedScripts(command: string, folder: string, limit: number): Promise<AgentCheckScript[]> {
  const root = await realpath(folder).catch(() => undefined), found = new Map<string, AgentCheckScript>();
  if (!root) return [];
  for (const { at } of scriptPlaces(command, root)) for (const place of at) {
    const real = await realpath(place).catch(() => undefined), path = real && insideOf(root, real);
    if (!real || !path || found.has(path)) continue;
    // One that cannot be read is left out: its check still stands in the list, where it can be turned off.
    const shown = await beginning(real, limit).catch(() => undefined);
    if (shown) found.set(path, { path, ...shown });
  }
  return [...found.values()];
}

/** Files of the folder the command names that could be run by it, and are not known to be: of these the person is told that an AI may change them. */
export function looseScripts(command: string, folder: string): string[] {
  let root: string;
  try { root = realpathSync(folder); } catch { return []; }
  const locked = new Set(scriptPlaces(command, root).flatMap(({ at }) => at)), loose = new Set<string>();
  for (const words of simpleCommands(command)) for (const word of words) {
    if (!PLAIN_PATH.test(word) || locked.has(resolve(root, word))) continue;
    try {
      const real = realpathSync(resolve(root, word)), at = insideOf(root, real), seen = statSync(real);
      if (at && seen.isFile() && ((seen.mode & 0o111) !== 0 || /\.(?:sh|bash|zsh|ps1|bat|cmd)$/u.test(word))) loose.add(at);
    } catch { /* No file. */ }
  }
  return [...loose];
}

/** A word that reads as a file's place and nothing else: only such a one is kept from an AI before the file is there. */
const PLAIN_PATH = /^(?:\.{0,2}\/)?[\p{L}\p{N}_@+.-]+(?:\/[\p{L}\p{N}_@+.-]+)*$/u;
/** Where a file that is not there would be made: the last folder on the way that is there, by its real place, and the rest as written. */
function placeToBe(path: string): string {
  const above = dirname(path);
  if (above === path) return path;
  try { return join(realpathSync(above), basename(path)); } catch { return join(placeToBe(above), basename(path)); }
}

/** The links a place is reached through below the root: swapping one swaps the script. */
function linksTo(root: string, place: string): string[] {
  const inside = insideOf(root, place), links: string[] = [];
  if (!inside) return links;
  let at = root;
  for (const part of inside.split("/")) { at = join(at, part); try { if (lstatSync(at).isSymbolicLink()) links.push(at); } catch { break; } }
  return links;
}

/**
 * The same places, asked for right before a write or a command: it is answered in one tick. Each as the command writes it, the links on the way to it
 * and the file it comes to, which may lie outside the folder. One that is missing counts too, or an AI could write what the check then runs.
 */
export function scriptPathsNow(command: string, folder: string): string[] {
  let root: string;
  try { root = realpathSync(folder); } catch { return []; }
  return [...new Set(scriptPlaces(command, root).flatMap(({ word, at, there }) => at.flatMap(place => {
    const links = linksTo(root, place);
    if (there) return [...links, realpathSync(place)];
    const real = PLAIN_PATH.test(word) ? placeToBe(place) : undefined;
    return [...links, ...(real && insideOf(root, real) ? [real] : [])];
  })))];
}

/** Whether what the command does is written in the folder's `package.json`, which a round may change. */
export const runsPackageScript = (command: string): boolean => simpleCommands(command).some(words => { const at = words.findIndex(word => !ASSIGNS.test(word) && !KEYWORDS.has(word)); return [words[at], started(words)[0]].some(word => word !== undefined && PACKAGE_RUNNERS.has(basename(word))); });
