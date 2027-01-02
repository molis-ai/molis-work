import { open, realpath } from "node:fs/promises";
import { lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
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
 * that runs too. `inline`: the code is in the command itself, `code` the same among short options written as one word; `looks`: what follows is only
 * looked at or tested, and has to stay the AI's to put right, `only` the same among short options; `program`: its first word that is no option is the
 * code, unless an option gave it that, and what follows is only read.
 */
interface Interpreter { readonly takes?: readonly string[]; readonly loads?: readonly string[]; readonly inline?: readonly string[]; readonly code?: RegExp; readonly glued?: RegExp; readonly looks?: readonly string[]; readonly only?: RegExp; readonly program?: true }
const INTERPRETERS: Readonly<Record<string, Interpreter>> = (() => {
  // A shell takes its short options in one word, so `-lc` and `-ec` give it a command as `-c` does.
  // Floor (Decision 90, S-42/C-06): shell/interpreter option shapes identify code-bearing arguments so `{file}` and script paths cannot slip past option bundling or glued values.
  const shell = { loads: ["--rcfile", "--init-file"], code: /^-[A-Za-z]*c[A-Za-z]*$/u, glued: /^-[A-Za-z]*c(.+)$/su, only: /^-[A-Za-z]*n[A-Za-z]*$/u };
  const node = { takes: ["-C", "--conditions", "--env-file", "--test-reporter", "--test-name-pattern", "--tsconfig", "-P", "--project"], loads: ["--import", "-r", "--require", "--loader", "--experimental-loader"], inline: ["--eval", "--print"], code: /^-(?:pe|e|p)$/u, glued: /^-(?:pe|e|p)(.+)$/su, looks: ["--test", "--check", "-c"] };
  const python = { takes: ["-W", "-X"], inline: ["-m"], code: /^-[A-Za-z]*c$/u, glued: /^-[A-Za-z]*c(.+)$/su };
  const perl = { takes: ["-I", "-M"], code: /^-(?![IMmr])[A-Za-z0-9]*[eE]$/u, glued: /^-(?![IMmr])[A-Za-z0-9]*[eE](.+)$/su, only: /^-[TWvw]*c[TWvw]*$/u };
  const ruby = { ...perl, takes: ["-I"], loads: ["-r"], glued: /^-(?![IMmr])[A-Za-z0-9]*e(.+)$/su };
  const awk = { program: true as const, takes: ["-F", "-v", "--field-separator", "--assign"], loads: ["-f", "--file"], inline: ["-e", "--source"], glued: /^-e(.+)$/su };
  const sed = { program: true as const, takes: ["-l"], loads: ["-f", "--file"], inline: ["--expression"], code: /^-[nErsuz]*e$/u, glued: /^-[nErsuz]*e(.+)$/su };
  const says = { code: /^-[eE]$/u, glued: /^-[eE](.+)$/su };
  return { awk, gawk: awk, mawk: awk, nawk: awk, sed, gsed: sed, osascript: { ...says, takes: ["-l"] }, lua: says, luajit: says, julia: says, elixir: says, groovy: says, Rscript: says, expect: { code: /^-c$/u, glued: /^-c(.+)$/su }, pwsh: { takes: ["-ExecutionPolicy"], inline: ["-Command", "-c"], loads: ["-File"] },
    bash: shell, sh: shell, zsh: shell, dash: shell, ksh: shell, fish: { code: /^-c$/u, glued: /^-c(.+)$/su, looks: ["-n", "--no-execute"] }, node, tsx: node, "ts-node": node, "vite-node": node, jiti: node, bun: { ...node, looks: ["test", "build", "install", "add", "pm", "outdated"] },
    deno: { takes: ["-c", "--config"], inline: ["eval"], looks: ["check", "lint", "fmt", "test", "bench", "doc", "info", "cache", "compile", "bundle", "task"] },
    go: { takes: ["-C", "-tags", "-ldflags", "-gcflags"], looks: ["build", "test", "vet", "fmt", "install", "generate", "get", "mod", "list", "doc", "tool", "env", "version", "work", "clean"] },
    python, ruby, perl, php: { takes: ["-c", "-d"], code: /^-r$/u, glued: /^-r(.+)$/su, looks: ["-l", "--syntax-check"] }, source: {}, ".": {} };
})();
/** A program by the name it is known by: `tsx@4` as a package runner takes it, `python3.12` as it is installed. */
const programName = (word: string) => basename(word).replace(/(?<=.)@.*$/u, "").replace(/^(python|ruby|perl|php|node|bash)[\d.]+$/u, "$1");
const interpreter = (word: string): (Interpreter & { readonly name: string }) | undefined => { const name = programName(word); return Object.hasOwn(INTERPRETERS, name) ? { name, ...INTERPRETERS[name]! } : undefined; };
/** Words that stand before a command and run it. */
const KEYWORDS: ReadonlySet<string> = new Set(["then", "do", "else", "elif", "if", "while", "until", "!", "{"]);
/** What stands before a command: its options that take the next word, which of these say the folder it runs in, and which leave that untold. */
interface Before { readonly words?: readonly string[]; readonly takes: readonly string[]; readonly into?: readonly string[]; readonly elsewhere?: readonly string[] }
/** Programs that run the command after them. */
const WRAPPERS: Readonly<Record<string, Before>> = { exec: { takes: ["-a"] }, command: { takes: [] }, env: { takes: ["-u", "--unset"], into: ["-C", "--chdir"] }, time: { takes: ["-f", "-o"] }, nohup: { takes: [] }, nice: { takes: ["-n"] },
  sudo: { takes: ["-u", "-g", "-h", "-p", "-C", "-R", "-T", "-U", "--user", "--group"], into: ["-D", "--chdir"] }, xargs: { takes: ["-I", "-J", "-L", "-n", "-P", "-s", "-d", "-a", "-E"] }, timeout: { takes: ["-s", "-k", "--signal", "--kill-after"] }, gtimeout: { takes: ["-s", "-k", "--signal", "--kill-after"] },
  stdbuf: { takes: ["-i", "-o", "-e"] }, setsid: { takes: [] }, caffeinate: { takes: ["-t", "-w"] }, corepack: { takes: [] }, "cross-env": { takes: [] }, dotenv: { takes: ["-e", "-c"] } };
/** Package managers and their like: after which of their words a command stands, or at once where they have none. */
const RUNNERS: Readonly<Record<string, Before>> = (() => {
  const npx = { takes: ["-p", "--package"], elsewhere: ["-w", "--workspace"] }, run = { words: ["run"], takes: [] as string[] };
  return { pnpm: { words: ["exec", "dlx"], takes: ["--package", "--config"], into: ["--dir", "-C"], elsewhere: ["--filter", "-F", "--filter-prod"] }, npm: { words: ["exec", "x"], takes: ["-p", "--package", "--config"], into: ["--prefix", "-C"], elsewhere: ["-w", "--workspace"] },
    yarn: { words: ["exec", "dlx"], takes: ["-p", "--package"], into: ["--cwd"] }, bun: { words: ["x"], takes: [], into: ["--cwd"], elsewhere: ["--filter", "-F"] }, npx, bunx: npx,
    uv: { words: ["run"], takes: ["--with", "--with-editable", "--with-requirements", "--python", "-p", "--group", "--only-group", "--extra", "--env-file", "--index", "--index-url", "--package"], into: ["--directory", "--project"] }, uvx: { takes: ["--from", "--with", "--python", "-p", "--index", "--index-url"] },
    poetry: { words: ["run"], takes: [], into: ["-C", "--directory", "-P", "--project"] }, pipenv: run, rye: run, hatch: { ...run, takes: ["-e", "--env", "-p", "--project"] }, pdm: { ...run, into: ["-p", "--project"] },
    conda: { ...run, takes: ["-n", "--name", "-p", "--prefix"], into: ["--cwd"] }, mamba: { ...run, takes: ["-n", "--name", "-p", "--prefix"], into: ["--cwd"] }, mise: { words: ["exec", "x"], takes: [], into: ["-C", "--cd"] }, bundle: { words: ["exec"], takes: ["--gemfile"] } };
})();
const PACKAGE_RUNNERS: ReadonlySet<string> = new Set(["npm", "pnpm", "yarn", "bun", "npx", "bunx"]);
const ASSIGNS = /^[A-Za-z_][A-Za-z0-9_]*=/u;

/** A word of a command: as the program gets it, and `live`, what of it the shell itself reads before, with whatever is put in place of something else. */
interface Word { readonly text: string; readonly live: string }
/** One program with its words. `piped`: it reads what the command before it writes. */
interface Simple { readonly words: readonly Word[]; readonly piped: boolean }
/** Marks among the words of how a command reads its input: from a file, from the lines below, those kept as they are written, or from the next word. No word a person writes. */
const FROM = "\0<", HERE = "\0<<", HERE_KEPT = "\0<<'", HERE_WORD = "\0<<<";
/** Marks a Bash arithmetic evaluation `(( ... ))` or `$(( ... ))` whose body the shell evaluates as code (S-42/C-06). */
const ARITH = "\0((";
const HERES: ReadonlySet<string> = new Set([HERE, HERE_KEPT, HERE_WORD]);

/** Where a group that has begun ends, past what is quoted or stands in a group of its own. */
function groupEnd(source: string, from: number): number {
  let depth = 1, quote: string | undefined;
  for (let at = from; at < source.length; at += 1) {
    const char = source[at]!;
    if (char === "\\" && quote !== "'") { at += 1; continue; }
    if (quote) { if (char === quote) quote = undefined; else if (quote === "\"" && char === "$" && source[at + 1] === "(") at = groupEnd(source, at + 2); continue; }
    if (char === "'" || char === "\"") quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")" && (depth -= 1) === 0) return at;
  }
  return source.length;
}

/** A shell line as simple commands of plain words: quotes taken off, the project's folder resolved, what is substituted a command of its own. */
function shellCommands(command: string): Simple[] {
  const source = command.replace(/\$(?:CLAUDE_PROJECT_DIR|PWD)\b|\$\{(?:CLAUDE_PROJECT_DIR|PWD)(?::?[-=?+][^}]*)?\}|\$\(\s*git rev-parse --show-toplevel\s*\)/gu, ".");
  const lines: { words: readonly Word[]; piped: boolean }[] = [], current: { words: Word[]; piped: boolean } = { words: [], piped: false };
  let word: { text: string; live: string } | undefined, quote: string | undefined;
  const add = (text: string, live = text) => { word ??= { text: "", live: "" }; word.text += text; word.live += live; };
  const push = () => { if (word !== undefined) current.words.push(word); word = undefined; }, next = (piped = false) => { push(); if (current.words.length) lines.push({ ...current }); current.words = []; current.piped = piped; };
  const mark = (text: string) => { push(); current.words.push({ text, live: "" }); };
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at]!;
    if (quote !== "'") {
      if (char === "$" && source[at + 1] === "(" && source[at + 2] === "(") {
        const inner = groupEnd(source, at + 3);
        if (source[inner + 1] === ")") {
          const body = source.slice(at + 3, inner);
          lines.push({ words: [{ text: ARITH, live: "" }, { text: body, live: body }], piped: false });
          add("", source.slice(at, inner + 2));
          at = inner + 1;
          continue;
        }
      }
      const from = char === "$" && source[at + 1] === "(" || (char === "<" || char === ">") && source[at + 1] === "(" && quote === undefined ? at + 2 : char === "`" ? at + 1 : undefined;
      if (from !== undefined) {
        const end = char === "`" ? (/(?<!\\)`/u.exec(source.slice(from))?.index ?? source.length - from) + from : groupEnd(source, from);
        // It runs before the command it stands in, and after those before that one.
        lines.push(...shellCommands(source.slice(from, end)));
        add("", source.slice(at, end + 1));
        at = end;
        continue;
      }
      if (char === "\\") { if (source[at + 1] !== "\n") add(source[at + 1] ?? "", ""); at += 1; continue; }
    }
    if (quote) { if (char === quote) quote = undefined; else add(char, quote === "'" ? "" : char); continue; }
    if (char === "(" && source[at + 1] === "(" && word === undefined) {
      const inner = groupEnd(source, at + 2);
      if (source[inner + 1] === ")") {
        next();
        const body = source.slice(at + 2, inner);
        lines.push({ words: [{ text: ARITH, live: "" }, { text: body, live: body }], piped: false });
        at = inner + 1;
        continue;
      }
    }
    if (char === "'" || char === "\"") { quote = char; add(""); }
    else if (char === "#" && word === undefined) { const end = source.indexOf("\n", at); next(); if (end < 0) break; at = end; }
    else if (/\s/u.test(char)) { if (char === "\n") next(); else push(); }
    else if (char === "|") { const piped = source[at + 1] !== "|"; if (!piped || source[at + 1] === "&") at += 1; next(piped); }
    else if ("();&".includes(char)) next();
    else if (char === "<") {
      const here = /^<<<|^<<-?\s*(['"\\]?)/u.exec(source.slice(at));
      mark(here ? here[0] === "<<<" ? HERE_WORD : here[1] ? HERE_KEPT : HERE : FROM);
      if (here) at += here[0] === "<<<" ? 2 : here[0].length - 1 - (here[1]?.length ?? 0);
    } else add(char);
  }
  next();
  return lines;
}

/** Splits an `env -S` / `--split-string` argument into words following GNU/BSD env quoting and escape rules. */
function splitEnvString(word: Word): Word[] {
  const source = word.text, keepLive = word.live.length > 0, out: Word[] = [];
  let token: { text: string; live: string } | undefined, quote: string | undefined;
  const add = (text: string, live = text) => { token ??= { text: "", live: "" }; token.text += text; token.live += live; };
  const flush = () => { if (token !== undefined) { out.push(token); token = undefined; } };
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at]!;
    if (quote === "'") { if (char === "'") quote = undefined; else add(char, keepLive ? char : ""); continue; }
    if (char === "\\") {
      const next = source[at + 1];
      if (next === undefined) break;
      const escaped = next === "_" ? " " : next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next;
      add(escaped, keepLive ? escaped : "");
      at += 1;
      continue;
    }
    if (quote === "\"") { if (char === "\"") quote = undefined; else add(char); continue; }
    if (char === "'" || char === "\"") { quote = char; add("", ""); }
    else if (char === "#" && token === undefined) break;
    else if (/\s/u.test(char)) flush();
    else add(char);
  }
  flush();
  return out;
}

/** The words from the first that is no option, nor the value of one, nor a number or a time. `at` is told the folder an option says, or none where it leaves that untold. */
function past(words: readonly Word[], { takes, into = [], elsewhere = [] }: Before, folder: (path: string | undefined) => void = () => undefined): readonly Word[] {
  for (let at = 0; at < words.length; at += 1) {
    const { text } = words[at]!, cut = text.indexOf("="), option = text.startsWith("--") && cut > 0 ? text.slice(0, cut) : text, value = option === text ? words[at + 1]?.text : text.slice(cut + 1);
    if (into.includes(option)) folder(value); else if (elsewhere.includes(option)) folder(undefined);
    if (option === text && [takes, into, elsewhere].some(options => options.includes(text))) at += 1;
    else if (!text.startsWith("-") && !/^\d+(?:\.\d+)?[smhd]?$/u.test(text)) return words.slice(at);
  }
  return [];
}

/** Extracts an option value whether unglued (`-f file`), `--long=file`, or glued short (`-ffile`). */
function optionValue(args: readonly Word[], at: number, options: readonly string[]): { readonly value: Word | undefined; readonly next: number } | undefined {
  const word = args[at]!, { text } = word, cut = text.indexOf("=");
  if (options.includes(text)) return { value: args[at + 1], next: at + 1 };
  if (text.startsWith("--") && cut > 0 && options.includes(text.slice(0, cut))) return { value: { text: text.slice(cut + 1), live: word.live }, next: at };
  if (!text.startsWith("--")) {
    for (const opt of options) {
      if (/^-[A-Za-z]$/u.test(opt) && text.startsWith(opt) && text.length > opt.length) {
        return { value: { text: text.slice(opt.length), live: word.live }, next: at };
      }
    }
  }
  return undefined;
}

/** Extracts an inline code argument glued to a short option (e.g. `sh -c'echo {}'`, `bash -c"./scripts/check.sh"`, `node -e'...'`). */
function gluedCode(known: Interpreter, word: Word): Word | undefined {
  const { text } = word;
  if (!known.glued || text.startsWith("--") || known.code?.test(text)) return undefined;
  const match = known.glued.exec(text);
  return match ? { text: match[1]!, live: word.live } : undefined;
}

/** What a simple command really starts, past the words that only stand before it. `into`: the folders these say it runs in; `untold`: it runs in one they do not name; `shellRunner`: a package runner invoked with `-c`/`--call`/`--shell-mode`. */
interface Started { readonly words: readonly Word[]; readonly into: readonly string[]; readonly untold: boolean; readonly shellRunner: boolean }
function started(words: readonly Word[]): Started {
  const into: string[] = [];
  let rest = words, untold = false, shellRunner = false, envSplits = 0;
  const folder = (path: string | undefined) => { if (path === undefined) untold = true; else into.push(path); }, found = (at: readonly Word[]): Started => ({ words: at, into, untold, shellRunner });
  for (;;) {
    const at = rest.findIndex(({ text }) => !ASSIGNS.test(text));
    if (at < 0) return found([]);
    rest = rest.slice(at);
    const first = rest[0]!.text, program = programName(first);
    if (KEYWORDS.has(first)) { rest = rest.slice(1); continue; }
    // `command -v node` only asks where it is.
    if (program === "command" && /^-[vV]+$/u.test(rest[1]?.text ?? "")) return found([]);
    if (program === "env") {
      const args = rest.slice(1);
      let nextRest: readonly Word[] = [];
      for (let i = 0; i < args.length; i += 1) {
        const word = args[i]!, { text } = word;
        if (text === "--" || text === "-") { nextRest = args.slice(i + 1); break; }
        const chdir = optionValue(args, i, ["-C", "--chdir"]);
        if (chdir) { folder(chdir.value?.text); i = chdir.next; continue; }
        const split = text === "-S" || text === "--split-string" ? { value: args[i + 1], next: i + 1 }
          : text.startsWith("--split-string=") ? { value: { text: text.slice("--split-string=".length), live: word.live }, next: i }
          : !text.startsWith("--") && /^-[A-Za-z]*S(.*)$/su.test(text)
            ? (() => { const tail = /^-[A-Za-z]*S(.*)$/su.exec(text)![1]!; return tail ? { value: { text: tail, live: word.live }, next: i } : { value: args[i + 1], next: i + 1 }; })()
          : undefined;
        if (split) {
          if (split.value && envSplits < 8) {
            envSplits += 1;
            nextRest = [{ text: "env", live: "" }, ...splitEnvString(split.value), ...args.slice(split.next + 1)];
            break;
          }
          i = split.next;
          continue;
        }
        const unset = optionValue(args, i, ["-u", "--unset", "-P", "-a", "--argv0"]);
        if (unset) { i = unset.next; continue; }
        if (text.startsWith("-") || ASSIGNS.test(text)) continue;
        nextRest = args.slice(i);
        break;
      }
      rest = nextRest;
      if (!rest.length) return found([]);
      continue;
    }
    if (Object.hasOwn(WRAPPERS, program)) { rest = past(rest.slice(1), WRAPPERS[program]!, folder); continue; }
    if (!Object.hasOwn(RUNNERS, program)) return found(rest);
    const before = RUNNERS[program]!, rawArgs = rest.slice(1), own = past(rawArgs, before, folder);
    if (PACKAGE_RUNNERS.has(program)) {
      const skipped = rawArgs.slice(0, rawArgs.length - own.length);
      if (skipped.some(({ text }) => /^(?:-c|--call(?:=.*)?|--shell-mode)$/u.test(text))) shellRunner = true;
    }
    if (!before.words || before.words.includes(own[0]?.text ?? "")) {
      const after = before.words ? past(own.slice(1), before, folder) : own;
      if (PACKAGE_RUNNERS.has(program) && before.words) {
        const subSkipped = own.slice(1, own.length - after.length);
        if (subSkipped.some(({ text }) => /^(?:-c|--call(?:=.*)?|--shell-mode)$/u.test(text))) shellRunner = true;
      }
      // A file of its own is run by the language the runner is for; `hatch` may name the environment before the program.
      rest = program === "uv" && after[0]?.text.endsWith(".py") ? [{ text: "python", live: "" }, ...after] : program === "hatch" && after[0] ? [{ ...after[0], text: after[0].text.replace(/^[^/:]*:/u, "") }, ...after.slice(1)] : after;
      if (!rest.length) return found([]);
      continue;
    }
    // `pnpm tsx …` starts what `pnpm exec tsx …` does; `bun x.ts` is a program of its own, and any other word is a script of `package.json`.
    if (own[0] !== undefined && interpreter(own[0].text) && program !== "bun") { rest = own; continue; }
    return found(rest);
  }
}

/** Reads as the place of a file, not as a program's or an option's name. */
const isPlace = (word: string) => word.includes("/") || /\.[A-Za-z0-9]+$/u.test(word);
interface ScriptWord { readonly word: string; readonly from: readonly string[]; /** The folder it is meant from is not in the command. */ readonly untold: boolean }
/** The words of a command that name the scripts it runs, each with the folders it may be meant from. `there`: whether a word is a file from one of those. */
function scriptWords(command: string, there: (word: string, from: readonly string[]) => boolean, start: readonly string[] = ["."]): readonly ScriptWord[] {
  const found: ScriptWord[] = [];
  // Where a `cd` leads, and the folder it started in: a group of its own ends where it began, and which one holds is not worked out here.
  let place = start;
  const under = (to: string, places: readonly string[]) => [...new Set([...places.map(one => isAbsolute(to) ? to : join(one, to)), ...places])];
  for (const { words } of shellCommands(command)) {
    const { words: [program, ...args], into, untold } = started(words);
    if (program === undefined) continue;
    const from = into.reduce<readonly string[]>((places, to) => under(to, places), place);
    const name = programName(program.text), runs = interpreter(program.text), see = (word: string) => { found.push({ word, from, untold }); };
    if (name === "cd" || name === "pushd") { const to = args.find(({ text }) => !text.startsWith("-"))?.text; if (to) place = under(to, place); continue; }
    if (name === "eval") { found.push(...scriptWords(args.map(({ text }) => text).join(" "), there, from)); continue; }
    if (!runs) { if (program.text.includes("/")) see(program.text); continue; }
    const { takes = [], loads = [], inline = [], code, looks = [], only, program: coded } = runs, shell = isShell(name);
    let looked = false, takesCommand = false, endOptions = false;
    for (let at = 0; at < args.length; at += 1) {
      const arg = args[at]!, word = arg.text, cut = word.indexOf("="), option = word.startsWith("--") && cut > 0 ? word.slice(0, cut) : word;
      if (!endOptions) {
        if (word === "--") { endOptions = true; continue; }
        if (shell) {
          if (code?.test(word)) {
            takesCommand = true;
            at += shellOptionArgs(name, word);
            continue;
          }
          const glued = gluedCode(runs, arg);
          if (glued) { found.push(...scriptWords(glued.text, there, from)); break; }
        } else {
          if (code?.test(word) || gluedCode(runs, arg)) break;
        }
        if (inline.includes(option)) break;
        if (looks.includes(word) || only?.test(word)) { looked = true; at += shellOptionArgs(name, word); continue; }
        const loaded = optionValue(args, at, loads);
        if (loaded) { at = loaded.next; if (loaded.value !== undefined && isPlace(loaded.value.text)) see(loaded.value.text); continue; }
        const taken = optionValue(args, at, takes);
        if (taken) { at = taken.next; continue; }
        const extra = shellOptionArgs(name, word);
        if (extra) { at += extra; continue; }
        if (HERES.has(word)) break;
        if (word === FROM || word.startsWith("-") || word.startsWith("+")) continue;
      }
      if (takesCommand) { found.push(...scriptWords(word, there, from)); break; }
      if (coded) break;
      // An option nobody here knows may take the word after it: only one that is a file, or reads as one, is the script.
      if (!there(word, from) && !isPlace(word)) continue;
      if (looked) continue;
      see(word);
      break;
    }
  }
  return found;
}

const isShell = (name: string) => name.endsWith("sh") && Object.hasOwn(INTERPRETERS, name);
const POSIX_SHELLS: ReadonlySet<string> = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
/** Number of following option-name words a POSIX shell short-option cluster consumes (`-o`/`+o`/`-O`/`+O` take separate words, never glued letters). */
const shellOptionArgs = (name: string, word: string): number => POSIX_SHELLS.has(name) && /^[-+][A-Za-z]+$/u.test(word) ? (word.match(/[oO]/gu)?.length ?? 0) : 0;

/** Stands for the file's name wherever the outer shell would put it. */
const NAMED = "\0file";
/** Programs that hand their words to a shell. */
const EVALUATES: ReadonlySet<string> = new Set(["eval", "trap", "watch", "parallel", "ssh", "su"]);
/** Floor (Decision 90, S-42/C-06): Bash `[[` binary operators whose operands undergo arithmetic/subscript evaluation. */
const ARITH_TEST_BINARY: ReadonlySet<string> = new Set(["-eq", "-ne", "-lt", "-le", "-gt", "-ge"]);
/** Floor (Decision 90, S-42/C-06): Bash `[[`/`[`/`test` unary operators whose variable operand evaluates array subscripts as arithmetic. */
const ARITH_TEST_UNARY: ReadonlySet<string> = new Set(["-v", "-R"]);
/** Floor (Decision 90, S-42/C-06): shell builtins that evaluate operands as arithmetic expressions when given `-i`. */
const DECLARE_BUILTINS: ReadonlySet<string> = new Set(["declare", "typeset", "local"]);
/** Variables a shell fills by itself with what it last read or was given. */
const FILLED: ReadonlySet<string> = new Set(["_", "REPLY", "OPTARG", "MAPFILE", "MOLIS_FILE", "CLAUDE_FILE_PATHS"]);
/** What fills the variables its words name. */
const FILLS: ReadonlySet<string> = new Set(["read", "for", "select", "mapfile", "readarray", "getopts", "printf"]);
/** Programs that start another one inside something else, by its words. */
const STARTS_INSIDE: ReadonlySet<string> = new Set(["docker", "docker-compose", "podman", "nerdctl", "kubectl", "nsenter", "chroot", "busybox", "wsl", "flatpak", "devcontainer", "distrobox", "nix", "nix-shell", "direnv", "vagrant"]);
/** Whether what the shell reads of a word has the file's name in it, by itself or by a variable that may hold it; what a script is given counts always. */
const holdsName = (live: string, names: ReadonlySet<string>) => live.includes(NAMED) || [...live.matchAll(/\$(?:\{[!#]?)?(?:([A-Za-z_]\w*)|([@*0-9]))/gu)].some(([, name, given]) => given !== undefined || names.has(name!));
/** The variables that may hold the file's name after these commands: given a word that has it, or another such variable, or read from somewhere. */
function namesHeld(commands: readonly string[]): ReadonlySet<string> {
  const names = new Set(FILLED), given: (readonly [name: string, value: string])[] = [];
  for (const { words } of commands.flatMap(shellCommands)) {
    const fills = FILLS.has(programName(started(words).words[0]?.text ?? ""));
    for (const { text, live } of words) {
      const to = /^([A-Za-z_]\w*)(?:\[[^\]]*\])?\+?=/u.exec(text);
      // One given nothing here may be a list, whose words read as a command of their own.
      if (to && text === to[0] && live === text) names.add(to[1]!); else if (to) given.push([to[1]!, text + live]); else if (fills) names.add(text);
    }
  }
  for (let before = -1; before !== names.size;) { before = names.size; for (const [name, value] of given) if (holdsName(value, names)) names.add(name); }
  return names;
}
/** What stands for each name in the words after `xargs`, where it was told to put them somewhere. */
function xargsMark(words: readonly Word[]): string | undefined {
  const from = words.findIndex(({ text }) => programName(text) === "xargs");
  if (from < 0) return undefined;
  const at = words.findIndex(({ text }, index) => index > from && /^-[IJ]|^-i|^--replace/u.test(text)), option = words[at]?.text;
  if (option === undefined) return undefined;
  return /^-[IJ]$/u.test(option) ? words[at + 1]?.text : option.replace(/^-[IJi]|^--replace=?/u, "") || "{}";
}
/** Whether a word is an inline code option for the given interpreter (separate, `--opt=val`, or glued short). */
function hasInlineCode(known: Interpreter, word: Word): boolean {
  const { text } = word, cut = text.indexOf("="), option = text.startsWith("--") && cut > 0 ? text.slice(0, cut) : text;
  return Boolean(known.code?.test(text) || known.inline?.includes(option) && option !== "-m" || gluedCode(known, word));
}
/**
 * Whether the file's name would end up in code: in what `sh -c`, `eval` or `node -e` is given to run, by itself or through a variable or a command that
 * was given it, or in what a shell reads to run. The name is chosen by whoever makes the file, an AI among them, so such a check is refused rather than
 * run (S-42).
 */
export function fileInCode(check: Pick<AgentCheck, "command" | "pace" | "when">): boolean {
  if (!namesFile(check)) return false;
  /** `around`: the commands this one is code of, whose variables it may have been given. */
  const inCode = (command: string, around: readonly string[] = []): boolean => {
    const all = [command, ...around], names = namesHeld(all), within = (code: string) => inCode(code, all), holds = (live: string) => holdsName(live, names);
    const named = ({ text, live }: Word) => text.includes(NAMED) || holds(live);
    /** Of one command. `stands`: a word that stands for a name in it. */
    const runs = (words: readonly Word[], piped: boolean, stands: string | undefined): boolean => {
      const { words: [program, ...args], shellRunner } = started(words);
      // `npx -c` has a shell run the word that then reads as its program.
      if (shellRunner) return program === undefined || [program, ...args].some(one => named(one) || stands !== undefined && one.text.includes(stands)) || within(program.text);
      if (program === undefined) return false;
      const carries = (word: Word) => named(word) || stands !== undefined && word.text.includes(stands);
      const holdsArith = (word: Word) => carries(word) || [...word.text.matchAll(/[A-Za-z_]\w*/gu)].some(match => names.has(match[0]));
      // A file name (or substitution holding it) executed directly as the command name runs arbitrary code (e.g. `echo $({file})`).
      if (carries(program)) return true;
      if (program.text === ARITH) return args.some(holdsArith);
      const name = programName(program.text), known = interpreter(program.text);
      if (name === "let") return args.some(holdsArith);
      if (DECLARE_BUILTINS.has(name) && args.some(({ text }) => !text.startsWith("--") && /^-[A-Za-z]*i[A-Za-z]*$/u.test(text))) return args.some(holdsArith);
      if (name === "[[") {
        for (let at = 0; at < args.length; at += 1) {
          const text = args[at]!.text;
          if (ARITH_TEST_BINARY.has(text) && (at > 0 && holdsArith(args[at - 1]!) || at + 1 < args.length && holdsArith(args[at + 1]!))) return true;
          if (ARITH_TEST_UNARY.has(text) && at + 1 < args.length && holdsArith(args[at + 1]!)) return true;
        }
        return false;
      }
      if (name === "[" || name === "test") {
        for (let at = 0; at < args.length; at += 1) {
          if (ARITH_TEST_UNARY.has(args[at]!.text) && at + 1 < args.length && holdsArith(args[at + 1]!)) return true;
        }
        return false;
      }
      if (EVALUATES.has(name)) return args.some(carries) || within(args.map(({ text }) => text).join(" "));
      if (name === "find") {
        for (let at = 0; at < args.length; at += 1) {
          if (!/^-(?:exec|ok)(?:dir)?$/u.test(args[at]!.text)) continue;
          let end = args.findIndex(({ text }, index) => index > at && (text === ";" || text === "+"));
          if (end < 0) end = args.length;
          if (runs(args.slice(at + 1, end), false, "{}")) return true;
          at = end;
        }
        return false;
      }
      // Its words may be another program with code of its own (`docker run node node -e …`).
      if (!known) return STARTS_INSIDE.has(name) && args.some((word, index) => {
        const inner = interpreter(word.text);
        return inner !== undefined && args.slice(index + 1).some(one => hasInlineCode(inner, one)) && runs(args.slice(index), false, stands);
      });
      const { inline = [], code, takes = [], loads = [], looks = [], only } = known, shell = isShell(known.name);
      // All the code its options give it, up to the first word that is none of these; a shell takes one operand after `-c` (past any further options or `--`).
      const told: (Word | undefined)[] = [];
      let takesCommand = false, endOptions = false, hasLoad = false, file = -1;
      for (let at = 0; at < args.length; at += 1) {
        const arg = args[at]!, { text } = arg, cut = text.indexOf("="), option = text.startsWith("--") && cut > 0 ? text.slice(0, cut) : text;
        if (!endOptions) {
          if (text === "--") { endOptions = true; continue; }
          if (shell) {
            if (code?.test(text)) {
              takesCommand = true;
              at += shellOptionArgs(known.name, text);
              continue;
            }
            const glued = gluedCode(known, arg);
            if (glued) { told.push(glued); break; }
          } else {
            if (code?.test(text)) { told.push(args[at += 1]); continue; }
            if (inline.includes(option) && option !== "-m") {
              told.push(option === text ? args[at += 1] : { text: text.slice(cut + 1), live: arg.live });
              continue;
            }
            const glued = gluedCode(known, arg);
            if (glued) { told.push(glued); continue; }
          }
          const loaded = optionValue(args, at, loads);
          if (loaded) { hasLoad = true; at = loaded.next; if (loaded.value && carries(loaded.value)) return true; continue; }
          const taken = optionValue(args, at, takes);
          if (taken) { at = taken.next; continue; }
          const extra = shellOptionArgs(known.name, text);
          if (extra) { at += extra; continue; }
          if (text === FROM || HERES.has(text)) { at += 1; continue; }
          if (text.startsWith("-") || text.startsWith("+")) { if (carries(arg)) return true; continue; }
        }
        if (takesCommand) { told.push(arg); break; }
        file = at;
        break;
      }
      if (takesCommand && !told.length) told.push(undefined);
      if (told.length) return told.some(one => one === undefined || carries(one) || shell && within(one.text));
      if (known.program) return file >= 0 && !hasLoad && carries(args[file]!);
      // One that only reads for syntax runs nothing.
      if (args.some(({ text }) => looks.includes(text) || only?.test(text))) return false;
      const reads = args.findIndex(({ text }) => text === "-" || shell && /^-[A-Za-z]*s$/u.test(text));
      const script = reads >= 0 && (file < 0 || reads < file) ? -1 : file;
      const options = script < 0 ? args : args.slice(0, script);
      if (script >= 0 || options.some(({ text }) => text === "-m")) return false;
      // Given no script it runs what it reads: lines kept as they are written hold no name, any other may.
      const here = args.findIndex(({ text }) => HERES.has(text));
      if (here >= 0) return args[here]!.text === HERE_WORD ? args[here + 1] === undefined || carries(args[here + 1]!) : args[here]!.text === HERE && holds(command);
      return !args.some(({ text }) => text === FROM) && (piped ? holds(command) : shell ? !options.some(({ text }) => /^--(?:version|help)$/u.test(text)) : options.every(({ text }) => text === "-"));
    };
    return shellCommands(command).some(({ words, piped }) => runs(words, piped, xargsMark(words)));
  };
  return inCode(withFile(check.command, () => NAMED, (quote, written) => quote === "'" ? written : NAMED));
}

export const insideOf = (root: string, real: string) => { const path = relative(root, real); return path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path) ? path.split(sep).join("/") : undefined; };

const isFile = (path: string) => { try { return statSync(path).isFile(); } catch { return false; } };
const isFolder = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };
/** Each script the command names, as the places it may be at: where it is a file, that; where it is none, all of them. `untold`: none of these may be the one that runs. */
function scriptPlaces(command: string, root: string): { readonly word: string; readonly at: readonly string[]; readonly there: boolean; readonly untold: boolean }[] {
  const places = (word: string, from: readonly string[]) => [...new Set(from.map(one => resolve(root, one, word)))];
  return scriptWords(command, (word, from) => places(word, from).some(isFile)).map(({ word, from, untold }) => {
    const all = places(word, from), files = all.filter(isFile);
    return files.length ? { word, at: files, there: true, untold } : { word, at: all, there: false, untold };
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

/**
 * What the command may run and is not known to be kept: files of the folder it names in a way nobody here knows, and scripts it runs in a folder it does
 * not say. Of these the person is told that an AI may change them.
 */
export function looseScripts(command: string, folder: string): string[] {
  let root: string;
  try { root = realpathSync(folder); } catch { return []; }
  const scripts = scriptPlaces(command, root), locked = new Set(scripts.flatMap(({ at }) => at)), loose = new Set(scripts.filter(one => one.untold).map(({ word }) => word));
  const words = shellCommands(command).flatMap(line => line.words.map(({ text }) => text)).filter(word => PLAIN_PATH.test(word)), folders = [root, ...words.map(word => resolve(root, word)).filter(isFolder)];
  for (const word of words) for (const place of folders.map(from => resolve(from, word))) {
    if (locked.has(place)) continue;
    try {
      const real = realpathSync(place), at = insideOf(root, real), seen = statSync(real);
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

/** Every link a place is reached through, one that leads to another among them: swapping any of them swaps the script. Outside the root only what a link says is looked at. */
function linksTo(root: string, place: string): string[] {
  const links = new Set<string>();
  const inside = (path: string): readonly [from: string, parts: readonly string[]] => { const below = insideOf(root, path); return below === undefined ? [dirname(path), [basename(path)]] : [root, below.split("/")]; };
  const walk = ([from, parts]: readonly [string, readonly string[]]): void => {
    let at = from;
    for (const [index, part] of parts.entries()) {
      at = join(at, part);
      let to: string;
      try { if (!lstatSync(at).isSymbolicLink()) continue; to = resolve(dirname(at), readlinkSync(at)); } catch { return; }
      if (links.has(at)) return;
      links.add(at);
      const [next, rest] = inside(to);
      walk([next, [...rest, ...parts.slice(index + 1)]]);
      return;
    }
  };
  if (insideOf(root, place) !== undefined) walk(inside(place));
  return [...links];
}

/** Linked folders a script of the command stands behind: a link is kept with all of what it leads to, so an AI can change nothing in these. */
export function foldersKeptWhole(command: string, folder: string): string[] {
  let root: string;
  try { root = realpathSync(folder); } catch { return []; }
  return [...new Set(scriptPlaces(command, root).flatMap(({ at }) => at.flatMap(place => linksTo(root, place))).filter(isFolder).flatMap(link => insideOf(root, link) ?? []))];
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
export const runsPackageScript = (command: string): boolean => shellCommands(command).some(({ words }) => {
  const first = words.find(({ text }) => !ASSIGNS.test(text) && !KEYWORDS.has(text));
  return [first, started(words).words[0]].some(word => word !== undefined && PACKAGE_RUNNERS.has(basename(word.text)));
});
