const MAX_PATTERN_LENGTH = 256;
const MAX_REGEX_REPEAT_COUNT = 100;
export const MAX_OAUTH_SETTING_VALUE_LENGTH = 1024;

interface AtomRange {
  readonly kind: "any" | "literal" | "class";
  readonly literal?: string;
  readonly ascii?: Uint8Array;
  readonly nonAscii?: boolean;
}

function makeAsciiClass(predicate: (code: number) => boolean, nonAscii: boolean): AtomRange {
  const ascii = new Uint8Array(128);
  for (let code = 0; code < 128; code += 1) if (predicate(code)) ascii[code] = 1;
  return { kind: "class", ascii, nonAscii };
}

function shorthandAtom(marker: string): AtomRange {
  switch (marker) {
    case "d": return makeAsciiClass(code => code >= 48 && code <= 57, false);
    case "D": return makeAsciiClass(code => !(code >= 48 && code <= 57), true);
    case "w": return makeAsciiClass(code => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95, false);
    case "W": return makeAsciiClass(code => !((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95), true);
    case "s": return makeAsciiClass(code => code === 32 || (code >= 9 && code <= 13), true);
    case "S": return makeAsciiClass(code => !(code === 32 || (code >= 9 && code <= 13)), true);
    default: return { kind: "any" };
  }
}

function parseCharClass(body: string): AtomRange {
  const negated = body.startsWith("^");
  const start = negated ? 1 : 0;
  const ascii = new Uint8Array(128);
  let nonAscii = negated;
  const setChar = (ch: string) => {
    const code = ch.codePointAt(0)!;
    if (code < 128) ascii[code] = 1;
    else nonAscii = true;
  };
  for (let i = start; i < body.length; i += 1) {
    let ch = body[i]!;
    if (ch === "\\" && i + 1 < body.length) {
      i += 1;
      const esc = body[i]!;
      if ("dDwWsSpP".includes(esc)) {
        const sub = shorthandAtom(esc);
        if (sub.kind !== "class" || !sub.ascii) return { kind: "any" };
        for (let c = 0; c < 128; c += 1) if (sub.ascii[c]) ascii[c] = 1;
        if (sub.nonAscii) nonAscii = true;
        continue;
      }
      ch = esc;
    }
    if (i + 2 < body.length && body[i + 1] === "-" && body[i + 2] !== undefined) {
      let endCh = body[i + 2]!;
      let advance = 2;
      if (endCh === "\\" && i + 3 < body.length) {
        endCh = body[i + 3]!;
        advance = 3;
      }
      const from = ch.codePointAt(0)!;
      const to = endCh.codePointAt(0)!;
      if (from <= to && to < 128) {
        for (let c = from; c <= to; c += 1) ascii[c] = 1;
      } else {
        nonAscii = true;
        if (from < 128) for (let c = from; c < 128; c += 1) ascii[c] = 1;
      }
      i += advance;
    } else {
      setChar(ch);
    }
  }
  if (negated) {
    for (let c = 0; c < 128; c += 1) ascii[c] = ascii[c] ? 0 : 1;
    return { kind: "class", ascii, nonAscii: true };
  }
  return { kind: "class", ascii, nonAscii };
}

interface GroupState {
  hasQuantifier: boolean;
  hasAlternation: boolean;
  openRepeats: AtomRange[];
}

function atomsCanOverlap(left: AtomRange, right: AtomRange): boolean {
  if (left.kind === "any" || right.kind === "any") return true;
  if (left.kind === "literal" && right.kind === "literal") return left.literal === right.literal;
  if (left.kind === "literal") return atomMatchesLiteral(right, left.literal!);
  if (right.kind === "literal") return atomMatchesLiteral(left, right.literal!);
  if (left.nonAscii && right.nonAscii) return true;
  if (left.ascii && right.ascii) {
    for (let c = 0; c < 128; c += 1) if (left.ascii[c] && right.ascii[c]) return true;
    return false;
  }
  return true;
}

function atomMatchesLiteral(atom: AtomRange, literal: string): boolean {
  if (atom.kind === "any") return true;
  if (atom.kind === "literal") return atom.literal === literal;
  const code = literal.codePointAt(0)!;
  return code < 128 ? atom.ascii?.[code] === 1 : Boolean(atom.nonAscii);
}

function readBraceQuantifier(
  pattern: string,
  start: number,
  maxRepeatCount: number,
): { readonly end: number; readonly min: number; readonly repeatsMultiple: boolean; readonly variableLength: boolean } | "too_large" | null {
  if (pattern[start] !== "{") return null;
  const match = /^\{(\d+)(?:,(\d*))?\}\??/u.exec(pattern.slice(start));
  if (!match) return null;
  const min = Number(match[1]);
  const maxRaw = match[2];
  const max = maxRaw === undefined ? min : maxRaw === "" ? Number.POSITIVE_INFINITY : Number(maxRaw);
  if (min > maxRepeatCount || (Number.isFinite(max) && max > maxRepeatCount)) return "too_large";
  return { end: start + match[0].length - 1, min, repeatsMultiple: max > 1, variableLength: min !== max };
}

/**
 * Linear-time structural guard against catastrophic backtracking (ReDoS) before untrusted manifest patterns reach
 * `new RegExp(...)`. Rejects oversized patterns, excessive repeat counts, backreferences, lookarounds, consecutive
 * quantifiers, adjacent overlapping variable quantifiers, and nested quantifiers or repeated alternations.
 */
export function regexPatternSafetyProblem(
  source: string,
  options: { readonly maxLength?: number; readonly maxRepeatCount?: number } = {},
): string | null {
  const maxLength = options.maxLength ?? MAX_PATTERN_LENGTH;
  const maxRepeatCount = options.maxRepeatCount ?? MAX_REGEX_REPEAT_COUNT;
  if (source.length === 0 || source.length > maxLength) {
    return "Regular expression is longer than the safety limit";
  }
  const stack: GroupState[] = [{ hasQuantifier: false, hasAlternation: false, openRepeats: [] }];
  let inClass = false;
  let classStart = 0;
  let lastAtom: "none" | "char" | "group" | "quantifier" = "none";
  let lastGroup: GroupState | null = null;
  let pendingAtom: AtomRange | null = null;

  const commitPending = () => {
    if (!pendingAtom) return;
    const current = stack[stack.length - 1]!;
    if (pendingAtom.kind === "literal" && pendingAtom.literal !== undefined) {
      const ch = pendingAtom.literal;
      current.openRepeats = current.openRepeats.filter(prev => atomMatchesLiteral(prev, ch));
    } else {
      current.openRepeats = [];
    }
    pendingAtom = null;
  };

  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index]!;
    if (ch === "\\") {
      const next = source[index + 1];
      if (!next) return "Regular expression has an incomplete escape";
      if (!inClass && ((next >= "1" && next <= "9") || next === "k")) {
        return "Regular expression cannot use backreferences";
      }
      index += 1;
      if (!inClass) {
        commitPending();
        const isShorthand = "dDwWsSpP".includes(next);
        pendingAtom = isShorthand ? shorthandAtom(next) : { kind: "literal", literal: next };
        lastAtom = "char";
        lastGroup = null;
      }
      continue;
    }
    if (inClass) {
      if (ch === "]") {
        inClass = false;
        pendingAtom = parseCharClass(source.slice(classStart, index));
        lastAtom = "char";
        lastGroup = null;
      }
      continue;
    }
    if (ch === "[") {
      commitPending();
      inClass = true;
      classStart = index + 1;
      lastGroup = null;
      continue;
    }
    if (ch === "(") {
      commitPending();
      if (source[index + 1] === "?") {
        const marker = source[index + 2];
        if (marker === ":") {
          index += 2;
        } else if (marker === "<" && source[index + 3] !== "=" && source[index + 3] !== "!") {
          index += 2;
        } else {
          return "Regular expression cannot use lookaround assertions";
        }
      }
      stack.push({ hasQuantifier: false, hasAlternation: false, openRepeats: [] });
      lastAtom = "none";
      lastGroup = null;
      continue;
    }
    if (ch === ")") {
      commitPending();
      if (stack.length <= 1) return "Regular expression has unmatched parentheses";
      lastGroup = stack.pop()!;
      const parent = stack[stack.length - 1]!;
      if (lastGroup.hasQuantifier) parent.hasQuantifier = true;
      if (lastGroup.hasAlternation) parent.hasAlternation = true;
      pendingAtom = { kind: "any" };
      lastAtom = "group";
      continue;
    }
    if (ch === "|") {
      commitPending();
      const current = stack[stack.length - 1]!;
      current.hasAlternation = true;
      current.openRepeats = [];
      lastAtom = "none";
      lastGroup = null;
      continue;
    }
    if (ch === "*" || ch === "+" || ch === "?" || ch === "{") {
      let min = ch === "+" ? 1 : 0;
      let repeatsMultiple = ch === "*" || ch === "+";
      let variableLength = true;
      if (ch === "{") {
        const brace = readBraceQuantifier(source, index, maxRepeatCount);
        if (brace === "too_large") return "Regular expression repeat count exceeds the safety limit";
        if (!brace) {
          commitPending();
          pendingAtom = { kind: "literal", literal: ch };
          lastAtom = "char";
          lastGroup = null;
          continue;
        }
        index = brace.end;
        min = brace.min;
        repeatsMultiple = brace.repeatsMultiple;
        variableLength = brace.variableLength;
      } else if (source[index + 1] === "?") {
        index += 1;
      }
      if (lastAtom === "quantifier" || lastAtom === "none") return "Regular expression has consecutive quantifiers";
      if (repeatsMultiple && lastAtom === "group" && lastGroup && (lastGroup.hasQuantifier || lastGroup.hasAlternation)) {
        return "Regular expression has nested quantifiers or repeated alternatives, which is a performance risk";
      }
      const current = stack[stack.length - 1]!;
      const atom = pendingAtom ?? { kind: "any" };
      pendingAtom = null;
      if (repeatsMultiple && variableLength) {
        if (current.openRepeats.some(prev => atomsCanOverlap(prev, atom))) {
          return "Regular expression has adjacent overlapping quantifiers, which is a performance risk";
        }
        current.openRepeats.push(atom);
      } else if (min === 0) {
        // Optional single atom (`?` / `{0,1}`): keep open repeats alive across it so `a+b?a+` is caught.
      } else if (atom.kind === "literal" && atom.literal !== undefined) {
        const lit = atom.literal;
        current.openRepeats = current.openRepeats.filter(prev => atomMatchesLiteral(prev, lit));
      } else {
        current.openRepeats = [];
      }
      // Mark ANY quantifier (including `?` and `{0,1}`) so repeated groups like `(a?a)+` cannot bypass nesting detection.
      current.hasQuantifier = true;
      lastAtom = "quantifier";
      lastGroup = null;
      continue;
    }
    commitPending();
    pendingAtom = ch === "." ? { kind: "any" } : ch === "^" || ch === "$" ? null : { kind: "literal", literal: ch };
    lastAtom = "char";
    lastGroup = null;
  }
  commitPending();
  if (inClass || stack.length !== 1) return "Regular expression has unmatched parentheses";
  return null;
}

/**
 * Rejects oversized, invalid, lookaround, backreference, or nested-quantifier OAuth setting patterns
 * so untrusted integration manifests cannot trigger catastrophic regex backtracking (Q-cf2-04).
 */
export function isSafeOAuthPattern(value: unknown): value is string {
  if (typeof value !== "string" || regexPatternSafetyProblem(value) !== null) return false;
  try {
    return new RegExp(`^(?:${value})$`, "u") instanceof RegExp;
  } catch {
    return false;
  }
}
