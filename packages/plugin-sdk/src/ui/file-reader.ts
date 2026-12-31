import { LOCALE_TAG, type UiDefinitionRef, type UiDevicePreferences, type UiEnvironmentProblem, type UiEnvironmentSnapshot, type UiSkinFile, type UiSpecFile, type UiTextDirection, UI_FILE_LIMITS, type UiFileProblem, type UiFileResult } from "@molis-ai/molis-work-contracts/platform/ui";
import { isRecord } from "../json-value.js";

// What is on show for one page (specs/font-and-skin-system/a-section-contract.md §4). No I/O: the Host and a page run the same function, and a page, which
// reads no files, only merges its device preferences in. The snapshot holds identities and problems, never token values or translations.

/** A snapshot goes into the first-screen HTML, where bytes move to a place nothing measures, so its problems are bounded whatever a Home holds. */
export const UI_ENVIRONMENT_PROBLEM_LIMITS = { count: 8, field: 200 } as const;

export interface UiEnvironmentInput {
  readonly spec: UiSpecFile;
  readonly skin: UiSkinFile;
  /** A font someone chose. Left out, the skin's recommended font: changing the skin then changes the font too. */
  readonly font?: UiDefinitionRef;
  /** A monospace scheme someone chose. Left out, the font in force, whose `code` role already says what code is set in. */
  readonly mono?: UiDefinitionRef;
  readonly locale: {
    readonly tag: string;
    readonly source: UiEnvironmentSnapshot["locale"]["source"];
    /** The language pack's. Left out, `ltr`. */
    readonly direction?: UiTextDirection;
  };
  readonly device?: UiDevicePreferences | null;
  readonly problems?: readonly UiEnvironmentProblem[];
}

export const isLocaleTag = (value: unknown): value is string => typeof value === "string" && LOCALE_TAG.test(value);

/** What a snapshot says when the language it was given is not a tag (`LOCALE_TAG`). */
const UNDETERMINED_LOCALE = "und";

const identity = ({ id, revision }: UiDefinitionRef): UiDefinitionRef => ({ id, revision });

const written = ({ id, revision }: UiDefinitionRef): string => `${id}@${revision}`;

/** The full tag for `Intl`: en to en-US, zh to zh-CN. */
function formattingTag(tag: string): string {
  try {
    const locale = new Intl.Locale(tag);
    const region = locale.region ?? locale.maximize().region;
    return region ? new Intl.Locale(locale, { region }).toString() : locale.toString();
  } catch {
    // The tag is reported as a problem of the snapshot. A page still shows, in whatever `Intl` makes of it.
    return tag;
  }
}

function boundedProblems(problems: readonly UiEnvironmentProblem[]): readonly UiEnvironmentProblem[] {
  const { count, field } = UI_ENVIRONMENT_PROBLEM_LIMITS;
  const short = ({ code, subject, detail }: UiEnvironmentProblem): UiEnvironmentProblem => ({ code: code.slice(0, field), subject: subject.slice(0, field), ...(detail === undefined ? {} : { detail: detail.slice(0, field) }) });
  if (problems.length <= count) return problems.map(short);
  return [...problems.slice(0, count - 1).map(short), { code: "ui.environment_problems_more", subject: "problems", detail: `${problems.length - count + 1} more not listed` }];
}

/** Which skin, font and language are in force. Language changes neither skin nor font, and a skin does not change the language or a chosen font. */
export function resolveUiEnvironment(input: UiEnvironmentInput): UiEnvironmentSnapshot {
  const scheme = identity(input.font ?? input.skin.recommended_font);
  const mono = identity(input.mono ?? scheme);
  const valid = LOCALE_TAG.test(input.locale.tag);
  const problems = [...(valid ? [] : [{ code: "ui.environment_locale", subject: input.locale.tag }]), ...(input.problems ?? [])];
  // A tag that is no tag never reaches `revision` or `locale.tag`, which are not bounded like the problems: it is `und`, BCP 47 for "undetermined",
  // and what was given is left only in the problem, cut to its length there.
  const { source, direction = "ltr" } = input.locale;
  const tag = valid ? input.locale.tag : UNDETERMINED_LOCALE;
  return {
    revision: [written(input.spec), written(input.skin), written(scheme), written(mono), tag].join(";"),
    spec: identity(input.spec),
    skin: identity(input.skin),
    font: { scheme, policy: input.font === undefined ? "follow-skin" : "pinned", mono },
    locale: { tag, direction, source, formatting: formattingTag(tag) },
    device: input.device ?? null,
    problems: boundedProblems(problems),
  };
}

/** The server cannot read a device's preferences: a page merges them in. They are not part of `revision`, which says what was chosen. */
export function withDevicePreferences(snapshot: UiEnvironmentSnapshot, device: UiDevicePreferences): UiEnvironmentSnapshot {
  return { ...snapshot, device };
}

// Reading a file of ours (specs/font-and-skin-system/a-section-contract.md §3.1). Not published. The scan comes before `JSON.parse`, which would let the
// last of two equal names silently win, and it is a full grammar so that a problem has the same line and column in every runtime.

const DANGEROUS_NAMES = new Set(["__proto__", "constructor", "prototype"]);

const PLAIN_NAME = /^[A-Za-z_][\w-]*$/u;

const FIX_SYNTAX = "Fix the JSON syntax: property names and strings use double quotes, with no trailing commas or comments";

export const childPath = (path: string, name: string): string => (PLAIN_NAME.test(name) ? `${path}.${name}` : `${path}[${JSON.stringify(name)}]`);

interface ScanProblem { readonly path: string; readonly code: string; readonly reason: string; readonly fix: string; readonly offset: number }

interface JsonScan { readonly problems: readonly ScanProblem[]; readonly positions: ReadonlyMap<string, number> }

function scanJson(source: string, maxDepth: number): JsonScan {
  const problems: ScanProblem[] = [];
  const positions = new Map<string, number>([["$", 0]]);
  let at = 0;
  const skipSpace = () => {
    while (source[at] === " " || source[at] === "\n" || source[at] === "\r" || source[at] === "\t") at += 1;
  };
  const syntax = (path: string): false => {
    problems.push({ path, code: "ui.json_syntax", reason: at >= source.length ? "The file ends too early here" : `Unexpected ${JSON.stringify(source.slice(at, at + 8))}`, fix: FIX_SYNTAX, offset: at });
    return false;
  };
  /** Moves past one string and gives its token, or null when it is malformed. */
  const stringToken = (): string | null => {
    const start = at;
    at += 1;
    while (at < source.length && source[at] !== '"') {
      const code = source.charCodeAt(at);
      if (code < 0x20) return null;
      if (source[at] !== "\\") {
        at += 1;
      } else if (source[at + 1] === "u") {
        if (!/^[0-9a-fA-F]{4}$/u.test(source.slice(at + 2, at + 6))) return null;
        at += 6;
      } else {
        if (!'"\\/bfnrt'.includes(source[at + 1] ?? " ")) return null;
        at += 2;
      }
    }
    if (source[at] !== '"') return null;
    at += 1;
    return source.slice(start, at);
  };
  const objectBody = (path: string, depth: number): boolean => {
    at += 1;
    skipSpace();
    if (source[at] === "}") {
      at += 1;
      return true;
    }
    const seen = new Set<string>();
    for (;;) {
      skipSpace();
      const start = at;
      const token = source[at] === '"' ? stringToken() : null;
      if (token === null) return syntax(path);
      // Decoded, so `"__proto__"` is the name it means.
      const name = JSON.parse(token) as string;
      const child = childPath(path, name);
      if (DANGEROUS_NAMES.has(name)) problems.push({ path: child, code: "ui.json_dangerous_name", reason: `Property name ${name} is not allowed`, fix: "Delete this property", offset: start });
      else if (seen.has(name)) problems.push({ path: child, code: "ui.json_repeated_name", reason: `Property name ${name} is repeated: an ordinary parser would let the later one silently overwrite the earlier one`, fix: "Keep one and delete the others", offset: start });
      seen.add(name);
      positions.set(child, start);
      skipSpace();
      if (source[at] !== ":") return syntax(child);
      at += 1;
      if (!value(child, depth)) return false;
      skipSpace();
      if (source[at] === "}") {
        at += 1;
        return true;
      }
      if (source[at] !== ",") return syntax(path);
      at += 1;
    }
  };
  const arrayBody = (path: string, depth: number): boolean => {
    at += 1;
    skipSpace();
    if (source[at] === "]") {
      at += 1;
      return true;
    }
    for (let index = 0; ; index += 1) {
      const child = `${path}[${index}]`;
      skipSpace();
      positions.set(child, at);
      if (!value(child, depth)) return false;
      skipSpace();
      if (source[at] === "]") {
        at += 1;
        return true;
      }
      if (source[at] !== ",") return syntax(path);
      at += 1;
    }
  };
  const value = (path: string, depth: number): boolean => {
    skipSpace();
    const first = source[at];
    if (first === "{" || first === "[") {
      if (depth >= maxDepth) {
        problems.push({ path, code: "ui.json_too_deep", reason: `Nesting is deeper than ${maxDepth} levels`, fix: "Reduce the nesting; these files do not need to be this deep", offset: at });
        return false;
      }
      return first === "{" ? objectBody(path, depth + 1) : arrayBody(path, depth + 1);
    }
    if (first === '"') return stringToken() === null ? syntax(path) : true;
    const literal = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/uy;
    literal.lastIndex = at;
    if (!literal.test(source)) return syntax(path);
    at = literal.lastIndex;
    return true;
  };
  if (value("$", 0)) {
    skipSpace();
    if (at < source.length) syntax("$");
  }
  return { problems, positions };
}

export interface ProblemSink {
  readonly problems: UiFileProblem[];
  add(path: string, code: string, reason: string, fix: string): void;
}

function createSink(file: string, source: string, positions: ReadonlyMap<string, number>): ProblemSink & { addAt(path: string, code: string, reason: string, fix: string, offset: number): void } {
  const problems: UiFileProblem[] = [];
  let lineStarts: number[] | null = null;
  const place = (offset: number): { line: number; column: number } => {
    if (lineStarts === null) {
      lineStarts = [0];
      for (let index = source.indexOf("\n"); index !== -1; index = source.indexOf("\n", index + 1)) lineStarts.push(index + 1);
    }
    let [low, high] = [0, lineStarts.length - 1];
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (lineStarts[middle]! <= offset) low = middle;
      else high = middle - 1;
    }
    return { line: low + 1, column: offset - lineStarts[low]! + 1 };
  };
  const addAt = (path: string, code: string, reason: string, fix: string, offset: number | undefined) => {
    problems.push({ file, path, code, reason, fix, ...(offset === undefined ? {} : place(offset)) });
  };
  return { problems, addAt, add: (path, code, reason, fix) => addAt(path, code, reason, fix, positions.get(path)) };
}

export type StrictRead = { readonly ok: false; readonly problems: readonly UiFileProblem[] } | { readonly ok: true; readonly value: unknown; readonly sink: ProblemSink };

/** The bytes first, then the scan, then `JSON.parse`. */
export function readStrictJson(source: string, file: string, maxBytes: number | undefined, maxDepth: number = UI_FILE_LIMITS.depth): StrictRead {
  const bytes = maxBytes === undefined ? 0 : new TextEncoder().encode(source).length;
  if (maxBytes !== undefined && bytes > maxBytes) {
    return { ok: false, problems: [{ file, path: "$", code: "ui.file_too_large", reason: `The file is ${bytes} bytes; the limit is ${maxBytes}`, fix: "Reduce the content and try again" }] };
  }
  const scan = scanJson(source, maxDepth);
  const sink = createSink(file, source, scan.positions);
  for (const problem of scan.problems) sink.addAt(problem.path, problem.code, problem.reason, problem.fix, problem.offset);
  return sink.problems.length > 0 ? { ok: false, problems: sink.problems } : { ok: true, value: JSON.parse(source), sink };
}

/** Checks that `value` is an object holding every required field; unknown extension fields are ignored (decision 70). */
export function readObject(sink: ProblemSink, value: unknown, path: string, required: readonly string[], _optional: readonly string[] = []): Record<string, unknown> | null {
  if (!isRecord(value)) {
    sink.add(path, "ui.file_wrong_type", "This must be an object", `Write it as { ${required.join(", ")} }`);
    return null;
  }
  for (const name of required) {
    if (value[name] === undefined) sink.add(path, "ui.file_missing_field", `${name} is missing`, `Add ${name}`);
  }
  return value;
}

export function finishFile<T>(sink: ProblemSink, value: unknown): UiFileResult<T> {
  return sink.problems.length > 0 ? { ok: false, problems: sink.problems } : { ok: true, value: value as T };
}

export interface StrictJsonOptions {
  /** Which file, for the problems. */
  readonly file?: string;
  /** Compared with the source's bytes before anything is parsed. */
  readonly maxBytes?: number;
  readonly maxDepth?: number;
}

/**
 * JSON where a repeated property name, `__proto__`, `constructor` and `prototype` are refused before `JSON.parse` could let them pass: an ordinary
 * parser keeps the last of two equal names without a word. Problems carry the path (`$.light.ink`), the line and the column.
 */
export function parseStrictJson(source: string, options: StrictJsonOptions = {}): UiFileResult<unknown> {
  const read = readStrictJson(source, options.file ?? "input.json", options.maxBytes, options.maxDepth);
  return read.ok ? { ok: true, value: read.value } : read;
}
