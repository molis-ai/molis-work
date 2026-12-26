export interface SecretTokenPattern {
  readonly label: string;
  /** Stateless pattern matching one known high-confidence secret token shape (no `/g` flag, safe for `.test()`). */
  readonly pattern: RegExp;
  /** Raw regex body without boundary anchors, used to compose combined scanners without drift. */
  readonly body: string;
}

const TOKEN_PREFIX_BOUNDARY = String.raw`(?:^|(?<=[^A-Za-z0-9_])|(?<=\\[nrt]))`;

function tokenPattern(label: string, body: string): SecretTokenPattern {
  return Object.freeze({
    label,
    body,
    pattern: new RegExp(`${TOKEN_PREFIX_BOUNDARY}(?:${body})\\b`, "u"),
  });
}

/**
 * Single source of truth for high-confidence vendor and platform secret token shapes (C-02).
 * Shared across SDK redaction, onboarding secret holds/stripping, and portable config guards.
 *
 * The runtime has the same list for what it hides itself (`SECRET_TOKEN_SHAPES` of the Prologue SDK, which a plugin's code cannot reach); a kind added to one is
 * added to the other (`tests/secret-shapes.test.ts`). This one asks for a longer key after a short prefix, because here a hit also holds back a document.
 */
export const SECRET_TOKEN_PATTERNS: readonly SecretTokenPattern[] = Object.freeze([
  tokenPattern("GITHUB_PAT", String.raw`github_pat_[A-Za-z0-9_]{20,}`),
  tokenPattern("GITHUB_TOKEN", String.raw`gh[pousr]_[A-Za-z0-9_]{16,}`),
  tokenPattern("HUGGINGFACE_TOKEN", String.raw`hf_[A-Za-z0-9]{16,}`),
  tokenPattern("SLACK_TOKEN", String.raw`xox[baprs]-[A-Za-z0-9-]{8,}`),
  tokenPattern("GOOGLE_OAUTH_TOKEN", String.raw`ya29\.[A-Za-z0-9._-]{20,}`),
  tokenPattern("API_TOKEN", String.raw`sk-(?:proj|ant)-[A-Za-z0-9._-]{8,}|sk-[A-Za-z0-9_-]{20,}|(?:pk|rk|tvly)-(?=[A-Za-z_-]*[0-9])[A-Za-z0-9_-]{20,}`),
  tokenPattern("AWS_ACCESS_KEY_ID", String.raw`(?:AKIA|ASIA)[0-9A-Z]{16}`),
  tokenPattern("GOOGLE_API_KEY", String.raw`AIza[0-9A-Za-z_-]{20,}`),
  tokenPattern("STRIPE_LIVE_KEY", String.raw`[srp]k_live_[0-9A-Za-z]{20,}`),
  tokenPattern("NPM_TOKEN", String.raw`npm_[A-Za-z0-9]{20,}`),
  tokenPattern("NOTION_SECRET", String.raw`secret_[A-Za-z0-9]{43}`),
  tokenPattern("API_KEY_HEX", String.raw`key-[0-9a-f]{32}`),
]);

const COMBINED_SECRET_TOKEN_RE = new RegExp(
  `${TOKEN_PREFIX_BOUNDARY}(?:${SECRET_TOKEN_PATTERNS.map(entry => entry.body).join("|")})\\b`,
  "gu",
);

const SENSITIVE_KEY_RE =
  /^(?:(?:[a-z0-9_]+_)?(?:authorization|cookie|password|passwd|passphrase|secrets?|secret_key|api_key|private_key|credentials?|token)|session)$/u;

// Recurse into nested object scalars for all secret-bearing keys, while keeping structured `session` metadata objects intact.
const NESTED_OBJECT_SENSITIVE_KEY_RE =
  /^(?:[a-z0-9_]+_)?(?:authorization|cookie|password|passwd|passphrase|secrets?|secret_key|api_key|private_key|credentials?|token)$/u;

// Only an exact platform redaction marker is skipped; a `[REDACTED <secret>]` payload must still be redacted (C-02).
const ALREADY_REDACTED_RE = /^\[REDACTED(?: TOKEN| PRIVATE KEY)?\]$/u;
const MAX_JSON_OBJECT_DEPTH = 64;
const MAX_JSON_STRING_PARSE_DEPTH = 6;

const FLAT_KEY_NAMES = String.raw`(?:[A-Za-z0-9]{1,24}[_-]){0,3}(?:password|passwd|passphrase|secret(?:[_-]?key)?|api[_-]?key|private[_-]?key|credentials?|authorization|cookie|token)|session`;

// Only an exact marker is skipped; a value that merely starts with it is redacted (C-02).
const FLAT_MARKER = String.raw`\[REDACTED(?: TOKEN| PRIVATE KEY)?\]`;
const BARE_VALUE_CHAR = /[^\s&,;}\]]/u;
const EXACT_FLAT_MARKER = String.raw`(?:"${FLAT_MARKER}"|'${FLAT_MARKER}'|${FLAT_MARKER}(?!${BARE_VALUE_CHAR.source}))`;
const FLAT_VALUE = String.raw`(?:("(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*')|(?:${FLAT_MARKER}|\[REDACTED[ \t][^\r\n\[\]]*\]|${BARE_VALUE_CHAR.source})+)`;
const FLAT_KV_RE = new RegExp(
  String.raw`(?:^|(?<=[^A-Za-z0-9_\\])|(?<=\\[nrt]))((?:"|')?(?:${FLAT_KEY_NAMES})(?:"|')?)([ \t]*[:=][ \t]*)(?!${EXACT_FLAT_MARKER})${FLAT_VALUE}`,
  "gi",
);

const ESCAPED_JSON_KV_RE = new RegExp(
  String.raw`(\\"(?:${FLAT_KEY_NAMES})\\")([ \t]*:[ \t]*\\")(?!${FLAT_MARKER}\\")(?:[^"\\\r\n]|\\(?!"))*(\\")`,
  "gi",
);

/**
 * After "basic" or "bearer" in prose, one ordinary word stays ("our basic principles"): letters only, all lower case or with one leading
 * capital, with the full stops that end a sentence. Accepted cost (user decision, 2026-12-21): a credential made only of such letters is missed there. The header rules
 * run first and take the whole `Authorization:` line, whatever its value looks like.
 */
const PLAIN_WORD = /^[A-Za-z][a-z]*\.*$/u;

function normalizeSensitiveKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[-\s]+/g, "_");
}

function looksLikeJson(value: string): boolean {
  let start = 0;
  let end = value.length - 1;
  while (start <= end && value.charCodeAt(start) <= 32) start++;
  while (end >= start && value.charCodeAt(end) <= 32) end--;
  if (end - start < 1) return false;
  const first = value.charCodeAt(start);
  const last = value.charCodeAt(end);
  return (first === 123 && last === 125)
    || (first === 91 && last === 93)
    || (first === 34 && last === 34);
}

function redactFlatSecrets(value: string): string {
  // Match delimiters independently. An unmatched opener never restarts a scan for a closing delimiter,
  // and a truncated PEM private key without a closing END marker is redacted to the end of the text.
  const parts: string[] = [];
  let begin = -1, kept = 0;
  for (const marker of value.matchAll(/-----(BEGIN|END)(?: [A-Z0-9]+){0,4} PRIVATE KEY(?:\s+BLOCK)?-----/gi)) {
    if (marker[1]!.toUpperCase() === "BEGIN") {
      if (begin < 0) begin = marker.index;
    } else if (begin >= 0) {
      parts.push(value.slice(kept, begin), "[REDACTED PRIVATE KEY]");
      kept = marker.index + marker[0].length;
      begin = -1;
    }
  }
  if (begin >= 0) {
    parts.push(value.slice(kept, begin), "[REDACTED PRIVATE KEY]");
    kept = value.length;
  }
  const headers = (parts.length ? parts.join("") + value.slice(kept) : value)
    .replace(
      /(?:^|(?<=[^A-Za-z0-9_])|(?<=\\[nrt]))([a-z][a-z0-9+.-]{0,15}:\/\/)(?:\[REDACTED\][^/\s@]+|[^/\s:@]+:[^/\s@]+)@/gi,
      "$1[REDACTED]@",
    )
    .replace(
      /(?:^|(?<=[^A-Za-z0-9_])|(?<=\\[nrt]))(authorization|proxy-authorization|cookie|set-cookie)\s*:(?!\s*\[REDACTED(?: TOKEN| PRIVATE KEY)?\][ \t]*(?:[\r\n]|$))\s*[^\r\n]*/gi,
      "$1: [REDACTED]",
    )
    .replace(
      /(?:^|(?<=[^A-Za-z0-9_])|(?<=\\[nrt]))(Bearer|Basic)([ \t]+)(?!\[REDACTED(?: TOKEN| PRIVATE KEY)?\](?![A-Za-z0-9._+/=-]))(?:\[REDACTED(?: TOKEN| PRIVATE KEY)?\][A-Za-z0-9._+/=-]+|\[REDACTED[ \t][^\r\n\[\]]*\][A-Za-z0-9._+/=-]*|[A-Za-z0-9._+/=-]{6,})/gi,
      (match, scheme: string, gap: string) => PLAIN_WORD.test(match.slice(scheme.length + gap.length)) ? match : `${scheme}${gap}[REDACTED]`,
    )
    .replace(ESCAPED_JSON_KV_RE, "$1$2[REDACTED]$3")
    .replace(FLAT_KV_RE, (field, key, separator, quoted, offset, text) => {
      // Keep the quotes when removing them would join the marker to the following text on the next pass.
      const quote = quoted && BARE_VALUE_CHAR.test(text.charAt(offset + field.length)) ? quoted[0] : "";
      return `${key}${separator}${quote}[REDACTED]${quote}`;
    })
    .replace(COMBINED_SECRET_TOKEN_RE, "[REDACTED TOKEN]");
  // Consume the entire possible first segment even on a miss. Each dot-delimited segment is inspected at most three times.
  const header = /(?:^|(?<=[^A-Za-z0-9_])|(?<=\\[nrt]))eyJ[A-Za-z0-9_-]{10,}/g, tail = /\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/y;
  const result: string[] = [];
  let copied = 0;
  let candidate: RegExpExecArray | null;
  while ((candidate = header.exec(headers)) !== null) {
    tail.lastIndex = header.lastIndex;
    if (!tail.test(headers)) continue;
    result.push(headers.slice(copied, candidate.index), "[REDACTED TOKEN]");
    copied = header.lastIndex = tail.lastIndex;
  }
  return result.length ? result.join("") + headers.slice(copied) : headers;
}

type JsonRedactionResult<T = unknown> = { readonly value: T; readonly changed: boolean } | undefined;

function redactSensitiveJsonValue(
  value: unknown,
  objectDepth: number,
  stringDepth: number,
  redactNestedObjectScalars: boolean,
): JsonRedactionResult {
  if (typeof value === "string") {
    if (value.length === 0 || ALREADY_REDACTED_RE.test(value)) return { value, changed: false };
    return { value: "[REDACTED]", changed: true };
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return { value: "[REDACTED]", changed: true };
  }
  if (Array.isArray(value)) {
    if (objectDepth >= MAX_JSON_OBJECT_DEPTH) return undefined;
    let changed = false;
    const out: unknown[] = [];
    for (const item of value) {
      const next = redactSensitiveJsonValue(item, objectDepth + 1, stringDepth, redactNestedObjectScalars);
      if (!next) return undefined;
      if (next.changed) changed = true;
      out.push(next.value);
    }
    return { value: changed ? out : value, changed };
  }
  if (value !== null && typeof value === "object") {
    if (redactNestedObjectScalars) {
      if (objectDepth >= MAX_JSON_OBJECT_DEPTH) return undefined;
      const obj = value as Record<string, unknown>;
      let changed = false;
      const entries: Array<[string, unknown]> = [];
      for (const key of Object.keys(obj)) {
        const safeKey = redactFlatSecrets(key);
        if (safeKey !== key) changed = true;
        const next = redactSensitiveJsonValue(obj[key], objectDepth + 1, stringDepth, true);
        if (!next) return undefined;
        if (next.changed) changed = true;
        entries.push([safeKey, next.value]);
      }
      if (!changed) return { value: obj, changed: false };
      const out: Record<string, unknown> = {};
      for (const [key, val] of entries) {
        Object.defineProperty(out, key, { value: val, enumerable: true, writable: true, configurable: true });
      }
      return { value: out, changed: true };
    }
    return redactJsonObject(value as Record<string, unknown>, objectDepth + 1, stringDepth);
  }
  return { value, changed: false };
}

function redactJsonValue(value: unknown, objectDepth: number, stringDepth: number): JsonRedactionResult {
  if (typeof value === "string") {
    const next = redactString(value, stringDepth);
    return { value: next, changed: next !== value };
  }
  if (Array.isArray(value)) {
    if (objectDepth >= MAX_JSON_OBJECT_DEPTH) return undefined;
    let changed = false;
    const out: unknown[] = [];
    for (const item of value) {
      const next = redactJsonValue(item, objectDepth + 1, stringDepth);
      if (!next) return undefined;
      if (next.changed) changed = true;
      out.push(next.value);
    }
    return { value: changed ? out : value, changed };
  }
  if (value !== null && typeof value === "object") {
    return redactJsonObject(value as Record<string, unknown>, objectDepth + 1, stringDepth);
  }
  return { value, changed: false };
}

function redactJsonObject(
  obj: Record<string, unknown>,
  objectDepth: number,
  stringDepth: number,
): JsonRedactionResult<Record<string, unknown>> {
  if (objectDepth > MAX_JSON_OBJECT_DEPTH) return undefined;
  let changed = false;
  const entries: Array<[string, unknown]> = [];
  for (const key of Object.keys(obj)) {
    const safeKey = redactFlatSecrets(key);
    if (safeKey !== key) changed = true;
    const raw = obj[key];
    const normalizedKey = normalizeSensitiveKey(key);
    const next = SENSITIVE_KEY_RE.test(normalizedKey)
      ? redactSensitiveJsonValue(raw, objectDepth, stringDepth, NESTED_OBJECT_SENSITIVE_KEY_RE.test(normalizedKey))
      : redactJsonValue(raw, objectDepth, stringDepth);
    if (!next) return undefined;
    if (next.changed) changed = true;
    entries.push([safeKey, next.value]);
  }
  if (!changed) return { value: obj, changed: false };
  const out: Record<string, unknown> = {};
  for (const [key, val] of entries) {
    Object.defineProperty(out, key, { value: val, enumerable: true, writable: true, configurable: true });
  }
  return { value: out, changed: true };
}

function redactString(value: string, stringDepth: number): string {
  if (stringDepth < MAX_JSON_STRING_PARSE_DEPTH && looksLikeJson(value)) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed !== null && typeof parsed === "object") {
        const redacted = redactJsonValue(parsed, 0, stringDepth + 1);
        if (redacted) return redacted.changed ? JSON.stringify(redacted.value) : value;
      } else if (typeof parsed === "string") {
        const inner = redactString(parsed, stringDepth + 1);
        return inner !== parsed ? JSON.stringify(inner) : value;
      }
    } catch {
      // Not valid JSON — fall back to flat regex redaction.
    }
  }
  return redactFlatSecrets(value);
}

/**
 * External text (a feed item, a pasted page, a tool's output, an observed JSON payload) can contain copied credentials.
 * Redact common secret shapes (JSON keys including Cookie / authorization / session / double-encoded nested JSON strings,
 * private keys, auth and cookie headers, token / secret / password values, known token prefixes, JWTs) before a plugin
 * passes that text to a model, records it, or shows it back (C-02).
 */
export function redactSecrets(value: string): string {
  return redactString(value, 0);
}
