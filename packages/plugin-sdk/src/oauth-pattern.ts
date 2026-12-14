const MAX_PATTERN_LENGTH = 256;
const MAX_REGEX_REPEAT_COUNT = 100;
export const MAX_OAUTH_SETTING_VALUE_LENGTH = 1024;

interface GroupState {
  hasQuantifier: boolean;
  hasAlternation: boolean;
}

function readBraceQuantifier(
  pattern: string,
  start: number,
  maxRepeatCount: number,
): { readonly end: number; readonly repeatsMultiple: boolean } | "too_large" | null {
  if (pattern[start] !== "{") return null;
  const match = /^\{(\d+)(?:,(\d*))?\}\??/u.exec(pattern.slice(start));
  if (!match) return null;
  const min = Number(match[1]);
  const maxRaw = match[2];
  const max = maxRaw === undefined ? min : maxRaw === "" ? Number.POSITIVE_INFINITY : Number(maxRaw);
  if (min > maxRepeatCount || (Number.isFinite(max) && max > maxRepeatCount)) return "too_large";
  return { end: start + match[0].length - 1, repeatsMultiple: max > 1 };
}

/**
 * Linear-time structural guard against catastrophic backtracking (ReDoS) before untrusted manifest patterns reach
 * `new RegExp(...)`. Rejects oversized patterns, excessive repeat counts, backreferences, lookarounds, consecutive
 * quantifiers, and nested quantifiers or repeated alternations.
 */
export function regexPatternSafetyProblem(
  source: string,
  options: { readonly maxLength?: number; readonly maxRepeatCount?: number } = {},
): string | null {
  const maxLength = options.maxLength ?? MAX_PATTERN_LENGTH;
  const maxRepeatCount = options.maxRepeatCount ?? MAX_REGEX_REPEAT_COUNT;
  if (source.length === 0 || source.length > maxLength) {
    return "正则表达式长度超过安全上限";
  }
  const stack: GroupState[] = [{ hasQuantifier: false, hasAlternation: false }];
  let inClass = false;
  let lastAtom: "none" | "char" | "group" | "quantifier" = "none";
  let lastGroup: GroupState | null = null;

  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index]!;
    if (ch === "\\") {
      const next = source[index + 1];
      if (!next) return "正则表达式转义不完整";
      if (!inClass && ((next >= "1" && next <= "9") || next === "k")) {
        return "正则表达式不能使用反向引用";
      }
      index += 1;
      if (!inClass) {
        lastAtom = "char";
        lastGroup = null;
      }
      continue;
    }
    if (inClass) {
      if (ch === "]") {
        inClass = false;
        lastAtom = "char";
        lastGroup = null;
      }
      continue;
    }
    if (ch === "[") {
      inClass = true;
      lastGroup = null;
      continue;
    }
    if (ch === "(") {
      if (source[index + 1] === "?") {
        const marker = source[index + 2];
        if (marker === ":") {
          index += 2;
        } else if (marker === "<" && source[index + 3] !== "=" && source[index + 3] !== "!") {
          index += 2;
        } else {
          return "正则表达式不能使用环视断言";
        }
      }
      stack.push({ hasQuantifier: false, hasAlternation: false });
      lastAtom = "none";
      lastGroup = null;
      continue;
    }
    if (ch === ")") {
      if (stack.length <= 1) return "正则表达式括号不匹配";
      lastGroup = stack.pop()!;
      const parent = stack[stack.length - 1]!;
      if (lastGroup.hasQuantifier) parent.hasQuantifier = true;
      if (lastGroup.hasAlternation) parent.hasAlternation = true;
      lastAtom = "group";
      continue;
    }
    if (ch === "|") {
      stack[stack.length - 1]!.hasAlternation = true;
      lastAtom = "none";
      lastGroup = null;
      continue;
    }
    if (ch === "*" || ch === "+" || ch === "?" || ch === "{") {
      let repeatsMultiple = ch === "*" || ch === "+";
      if (ch === "{") {
        const brace = readBraceQuantifier(source, index, maxRepeatCount);
        if (brace === "too_large") return "正则表达式重复次数超过安全上限";
        if (!brace) {
          lastAtom = "char";
          lastGroup = null;
          continue;
        }
        index = brace.end;
        repeatsMultiple = brace.repeatsMultiple;
      } else if (source[index + 1] === "?") {
        index += 1;
      }
      if (lastAtom === "quantifier" || lastAtom === "none") return "正则表达式包含连续量词";
      if (repeatsMultiple && lastAtom === "group" && lastGroup && (lastGroup.hasQuantifier || lastGroup.hasAlternation)) {
        return "正则表达式包含嵌套量词或重复分支，存在性能风险";
      }
      // Mark ANY quantifier (including `?` and `{0,1}`) so repeated groups like `(a?a)+` cannot bypass nesting detection.
      stack[stack.length - 1]!.hasQuantifier = true;
      lastAtom = "quantifier";
      lastGroup = null;
      continue;
    }
    lastAtom = "char";
    lastGroup = null;
  }
  if (inClass || stack.length !== 1) return "正则表达式括号不匹配";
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
