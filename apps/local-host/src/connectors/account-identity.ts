import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { oauthPointerTokens } from "@molis-ai/molis-work-plugin-sdk/oauth";
import type { PluginCliMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";

export function credentialEcho(value: string, secret: string): boolean {
  return Boolean(secret) && (value.includes(secret) || value.includes(encodeURIComponent(secret)));
}

export function containsSecret(value: string): boolean {
  return redactSecrets(value) !== value || /\b(?:sk|rk)_test_[A-Za-z0-9_-]+/u.test(value);
}

/** C-02: only short, single-line public values can identify an account. Never truncate a fingerprint input. */
export function accountText(value: unknown): value is string {
  return typeof value === "string" && value.length <= 256 && Boolean(value.trim())
    && !/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value) && !containsSecret(value);
}

function valueAt(value: unknown, pointer: string): unknown {
  for (const token of oauthPointerTokens(pointer)) {
    if (Array.isArray(value) && /^\d+$/u.test(token)) value = value[Number(token)];
    else if (Array.isArray(value) && token === "length") value = value.length;
    else if (value && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, token)) value = (value as Record<string, unknown>)[token];
    else return undefined;
  }
  return value;
}

function json(raw: string): unknown {
  try { return JSON.parse(raw); } catch { return undefined; }
}

function publicValue(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return accountText(value) ? value.trim() : undefined;
}

/** A text client prints one handle or a labelled line. Multiple matching lines cannot identify one account. */
function lineValue(lines: string[], fields: readonly string[]): string | undefined {
  const matches: string[] = [];
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon > 0 && fields.some(field => field.slice(5).toLowerCase() === line.slice(0, colon).trim().toLowerCase())) {
      matches.push(line.slice(colon + 1).trim());
    } else if (lines.length === 1 && fields.includes("line:") && /^[\p{L}\p{N}_.@+-]+$/u.test(line)) matches.push(line);
  }
  return matches.length === 1 ? matches[0] : undefined;
}

export async function cliIdentity(spec: PluginCliMethodDeclaration, raw: string, follow: (args: readonly string[]) => Promise<string>) {
  const data = json(raw);
  const lines = raw.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  const read = (fields: readonly string[]) => {
    if (fields[0]?.startsWith("line:")) return lineValue(lines, fields);
    for (const field of fields) {
      const value = valueAt(data, field);
      if (value != null && value !== "") return value;
    }
    return undefined;
  };
  const shape = spec.account.find(rule => Object.entries(rule.when ?? {}).every(([key, value]) => read([key]) === value));
  if (!shape) return null;
  const label = publicValue(read(shape.label));
  if (!label) return null;
  const stable: string[] = [];
  for (const part of shape.stable) {
    const value = read(part.from);
    if (part.optional && value === undefined) { stable.push(""); continue; }
    let text = publicValue(value);
    if (!text) return null;
    if (part.format === "lowercase") text = text.toLowerCase();
    if (part.format === "digits" && !/^\d+$/u.test(text)) return null;
    if (part.format === "origin") {
      const url = URL.parse(text.startsWith("https:") ? text : "https://" + text);
      if (!url || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
      text = url.origin;
    }
    stable.push(text);
  }
  if (shape.follow_up) {
    const { args, match, id } = shape.follow_up;
    const rows = json(await follow(args));
    if (!Array.isArray(rows)) return null;
    const found = rows.filter(row => valueAt(row, match) === label);
    const key = found.length === 1 && publicValue(valueAt(found[0], id));
    if (!key) return null;
    stable.push(key);
  }
  // An organization and a person can have the same numeric id.
  return { label, stable, shape: spec.account.indexOf(shape) };
}
