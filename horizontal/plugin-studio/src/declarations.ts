import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord, parseJson } from "@molis-ai/molis-work-plugin-sdk";

/**
 * What the two packages a draft may import really export, as whoever writes a plugin at their own desk sees it in their editor. The team has
 * no such view: without it the only way to learn what a function takes is to build something and see. It reads the packages' own `.d.ts`, so it
 * says what this very product does, and nothing of the draft or of the person.
 */
export interface StudioDeclaration { readonly name: string; readonly from: string; readonly text: string }
export interface StudioDeclarationName { readonly name: string; readonly from: string; readonly about?: string }

const SDK = "@molis-ai/molis-work-plugin-sdk", CONTRACTS = "@molis-ai/molis-work-contracts";
/** How many names a search answers: enough to choose from, and few enough to read. */
const FOUND = 60;
/** How much of what the asked ones mention goes along with them, nearest first; what is left is named. */
const ALONG = 16_000;
const BEGINS = /^(?:\/\*\*|export\b|declare\b|import\b|interface\b|type\b|abstract\b|class\b|enum\b|const\b|function\b)/u;
const NAMED = /^(?:export )?(?:declare )?(?:abstract )?(?:function|const|let|class|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/mu;

/** One file as the compiler writes it: every statement begins at the start of a line, the comment that belongs to it right above. */
interface Declared { readonly own: ReadonlyMap<string, string>; readonly passed: ReadonlyMap<string, { readonly file: string; readonly name: string }>; readonly all: readonly string[] }
interface Known extends StudioDeclarationName { readonly file: string; readonly local: string }

function reader(root: (name: string) => string | null) {
  const files = new Map<string, Declared>(), exported = new Map<string, Map<string, { file: string; local: string }>>();
  const typesOf = (base: string, name: string): Map<string, string> => {
    const { exports } = (parseJson<{ exports?: Record<string, unknown> }>(readFileSync(join(base, "package.json"), "utf8"), {}));
    return new Map(Object.entries(exports ?? {}).flatMap(([path, entry]) => isRecord(entry) && typeof entry.types === "string" && !path.includes("*") ? [[name + path.slice(1), join(base, entry.types)] as const] : []));
  };
  const entries = new Map([SDK, CONTRACTS].flatMap(name => { const base = root(name); return base ? [...typesOf(base, name)] : []; }));
  const at = (from: string, given: string): string => given.startsWith(".") ? resolve(dirname(from), given.replace(/\.js$/u, ".d.ts")) : entries.get(given) ?? "";

  function read(file: string): Declared {
    const known = files.get(file);
    if (known) return known;
    const own = new Map<string, string>(), passed = new Map<string, { file: string; name: string }>(), all: string[] = [];
    const statements: string[] = [];
    let above = false;
    for (const line of existsSync(file) ? readFileSync(file, "utf8").split("\n") : []) {
      if (line.startsWith("//#")) continue;
      if (BEGINS.test(line) && !above) statements.push(line); else if (statements.length) statements[statements.length - 1] += `\n${line}`;
      // What follows a comment is what the comment is about.
      if (line.startsWith("/**")) above = true;
      else if (above && BEGINS.test(line)) above = false;
    }
    for (const statement of statements) {
      const code = statement.replace(/^\/\*\*[\s\S]*?\*\/\n?/u, ""), from = /\bfrom "([^"]+)";?\s*$/u.exec(code)?.[1];
      const list = /^export (?:type )?\{([\s\S]*?)\}/u.exec(code);
      if (/^export \* from /u.test(code)) all.push(at(file, from!));
      else if (list) for (const part of list[1]!.split(",").map(one => one.trim().replace(/^type /u, "")).filter(Boolean)) {
        const [name, as] = part.split(/\s+as\s+/u) as [string, string?];
        if (from || as) passed.set(as ?? name, { file: from ? at(file, from) : file, name });
      } else { const name = NAMED.exec(code)?.[1]; if (name) own.set(name, own.has(name) ? `${own.get(name)}\n${statement.trimEnd()}` : statement.trimEnd()); }
    }
    const found = { own, passed, all };
    files.set(file, found);
    return found;
  }
  /** Where a name is written that this file gives on. */
  function origin(file: string, name: string, seen = new Set<string>()): { file: string; local: string } | null {
    if (seen.has(`${file}\0${name}`)) return null;
    seen.add(`${file}\0${name}`);
    const { own, passed, all } = read(file), on = passed.get(name);
    if (on) return origin(on.file, on.name, seen);
    if (own.has(name)) return { file, local: name };
    for (const other of all) { const found = origin(other, name, seen); if (found) return found; }
    return null;
  }
  /** What importing this file gives. */
  function names(file: string): Map<string, { file: string; local: string }> {
    const known = exported.get(file);
    if (known) return known;
    const found = new Map<string, { file: string; local: string }>();
    exported.set(file, found);
    const { own, passed, all } = read(file);
    for (const other of all) for (const [name, place] of names(other)) found.set(name, place);
    for (const name of passed.keys()) { const place = origin(file, name); if (place) found.set(name, place); }
    for (const [name, text] of own) if (/^export\b/mu.test(text.replace(/^\/\*\*[\s\S]*?\*\/\n?/u, ""))) found.set(name, { file, local: name });
    return found;
  }
  const known = new Map<string, Known>();
  for (const [from, file] of entries) for (const [name, { file: where, local }] of names(file)) if (!known.has(name)) {
    const about = /^\/\*\*\s*([\s\S]*?)\*\//u.exec(read(where).own.get(local) ?? "")?.[1]?.replace(/^\s*\* ?/gmu, "").trim().split(/(?<=\.)\s/u)[0]?.replace(/\s+/gu, " ");
    known.set(name, { name, from, file: where, local, ...(about ? { about } : {}) });
  }
  return { known, text: ({ file, local }: Known) => read(file).own.get(local)! };
}

let packages: ReturnType<typeof reader> | undefined;
const installed = (name: string): string | null => {
  // The package's main entry is `dist/index.js` of the SDK; the contracts have none, so a path of theirs that is always there is asked for.
  const entry = fileURLToPath(import.meta.resolve(name === SDK ? SDK : `${CONTRACTS}/platform/plugin`)), base = entry.slice(0, entry.lastIndexOf(`${sep}dist${sep}`));
  return existsSync(join(base, "package.json")) ? base : null;
};

/** The exact declarations of `names` with those of the types they mention, and for `words` which names have one of them in what they are called or said to be for. */
export function sdkDeclarations({ names = [], words = [] }: { readonly names?: readonly string[]; readonly words?: readonly string[] }): { declarations: StudioDeclaration[]; unknown: string[]; mentioned?: string[]; found?: StudioDeclarationName[] } {
  const { known, text } = packages ??= reader(installed), asked = words.map(word => word.toLowerCase());
  const scored = !asked.length ? [] : [...known.values()].map(one => ({ one, score: asked.reduce((sum, word) => sum + (one.name.toLowerCase().includes(word) ? 2 : one.about?.toLowerCase().includes(word) ? 1 : 0), 0) }))
    .filter(({ score }) => score).sort((a, b) => b.score - a.score || Number(a.one.from.startsWith(CONTRACTS)) - Number(b.one.from.startsWith(CONTRACTS)));
  const given = [...new Set(names)].filter(name => known.has(name)), declarations: StudioDeclaration[] = given.map(name => ({ name, from: known.get(name)!.from, text: text(known.get(name)!) }));
  const reached = new Set(given), mentioned: string[] = [];
  let along = 0;
  // `declarations` grows as it is walked: what is mentioned by the asked ones comes before what those mention.
  for (const { text: body } of declarations) for (const [name] of body.replace(/\/\*\*[\s\S]*?\*\//gu, "").matchAll(/\b[A-Z][A-Za-z\d]+\b/gu)) {
    const one = known.get(name);
    if (!one || reached.has(name)) continue;
    reached.add(name);
    const next = text(one);
    if (along + next.length > ALONG) { mentioned.push(name); continue; }
    along += next.length;
    declarations.push({ name, from: one.from, text: next });
  }
  return {
    declarations, unknown: names.filter(name => !known.has(name)), ...(mentioned.length ? { mentioned } : {}),
    ...(asked.length ? { found: scored.slice(0, FOUND).map(({ one: { name, from, about } }) => ({ name, from, ...(about ? { about } : {}) })) } : {}),
  };
}
