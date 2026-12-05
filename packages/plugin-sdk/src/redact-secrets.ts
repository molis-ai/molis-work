/**
 * External text (a feed item, a pasted page, a tool's output) can contain copied credentials. Redact common secret shapes
 * (private keys, auth and cookie headers, token / secret / password values, known token prefixes, JWTs) before a plugin
 * passes that text to a model or shows it back.
 */
export function redactSecrets(value: string): string {
  // Match delimiters independently. An unmatched opener never restarts a scan for a closing delimiter.
  const parts: string[] = [];
  let begin = -1, kept = 0;
  for (const marker of value.matchAll(/-----(BEGIN|END)(?: [A-Z0-9]+)? PRIVATE KEY-----/gi)) {
    if (marker[1]!.toUpperCase() === "BEGIN") {
      if (begin < 0) begin = marker.index;
    } else if (begin >= 0) {
      parts.push(value.slice(kept, begin), "[REDACTED PRIVATE KEY]");
      kept = marker.index + marker[0].length;
      begin = -1;
    }
  }
  const headers = (parts.length ? parts.join("") + value.slice(kept) : value)
    .replace(
      /\b(authorization|proxy-authorization|cookie|set-cookie)\s*:\s*[^\r\n]*/gi,
      "$1: [REDACTED]",
    )
    .replace(
      /((?:"|')?(?:(?:access|refresh|id)[_-]?token|token|client[_-]?secret|api[_-]?key|password|passwd|credential|secret)(?:"|')?)(\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s&,;]+)/gi,
      "$1$2[REDACTED]",
    )
    .replace(
      /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|ya29\.[A-Za-z0-9._-]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b/g,
      "[REDACTED TOKEN]",
    );
  // Consume the entire possible first segment even on a miss. Each dot-delimited segment is inspected at most three times.
  const header = /\beyJ[A-Za-z0-9_-]{10,}/g, tail = /\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/y;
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
