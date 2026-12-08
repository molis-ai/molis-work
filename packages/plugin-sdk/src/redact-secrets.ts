/**
 * External text (a feed item, a pasted page, a tool's output) can contain copied credentials. Redact common secret shapes
 * (private keys, auth and cookie headers, token / secret / password values, known token prefixes, JWTs) before a plugin
 * passes that text to a model or shows it back.
 */
export function redactSecrets(value: string): string {
  // Match delimiters independently. An unmatched opener never restarts a scan for a closing delimiter,
  // and a truncated PEM private key without a closing END marker is redacted to the end of the text.
  const parts: string[] = [];
  let begin = -1, kept = 0;
  for (const marker of value.matchAll(/-----(BEGIN|END)(?: [A-Z0-9]+){0,4} PRIVATE KEY-----/gi)) {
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
      /(?:^|(?<=[^A-Za-z0-9_])|(?<=\\[nrt]))([a-z][a-z0-9+.-]{0,15}:\/\/)(?!\[REDACTED\b)[^/\s:@]+:[^/\s@]+@/gi,
      "$1[REDACTED]@",
    )
    .replace(
      /(?:^|(?<=[^A-Za-z0-9_])|(?<=\\[nrt]))(authorization|proxy-authorization|cookie|set-cookie)\s*:\s*[^\r\n]*/gi,
      "$1: [REDACTED]",
    )
    .replace(
      /(?:^|(?<=[^A-Za-z0-9_])|(?<=\\[nrt]))(Bearer|Basic)([ \t]+)(?!\[REDACTED\b)[A-Za-z0-9._+/=-]{6,}/gi,
      "$1$2[REDACTED]",
    )
    .replace(
      /((?:"|')?(?:(?:access|refresh|id)[_-]?token|token|client[_-]?secret|api[_-]?key|password|passwd|credential|secret)(?:"|')?)(\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s&,;]+)/gi,
      "$1$2[REDACTED]",
    )
    .replace(
      /(?:^|(?<=[^A-Za-z0-9_])|(?<=\\[nrt]))(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9_]{16,}|hf_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{8,}|ya29\.[A-Za-z0-9._-]{20,}|sk-(?:proj|ant)-[A-Za-z0-9._-]{8,}|sk-[A-Za-z0-9_-]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|[sr]k_live_[0-9A-Za-z]{20,}|secret_[A-Za-z0-9]{43}|key-[0-9a-f]{32})\b/g,
      "[REDACTED TOKEN]",
    );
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
