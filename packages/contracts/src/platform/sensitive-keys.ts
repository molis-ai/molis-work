/**
 * Sensitive unknown-field key detector (C-02 / Decision 90 / Decision 107 #1 & #15).
 *
 * One-way floor veto used when tolerant DTO parsers ignore ordinary forward-compatible unknown
 * keys: credential, proof, spoofing, and personal-asset keys must never pass through unknown
 * fields or survive into persisted cloud state.
 *
 * Mirrors `server/src/validation.rs` and `server/src/team-ai/gateway.mjs`; parity across TS,
 * Cloudflare Worker JS, and Rust is pinned by `tests/fixtures/sensitive-keys.json`.
 */

/** R8 L5 physical recursion bound matching sync-journal and `server/src/validation.rs`. */
export const SENSITIVE_KEY_MAX_DEPTH = 100;

/** Normalized exact credential/proof keys denied as unknown fields everywhere. */
export const SENSITIVE_CREDENTIAL_KEY_EXACT: readonly string[] = [
  "accesstoken",
  "accesstokens",
  "refreshtoken",
  "refreshtokens",
  "idtoken",
  "idtokens",
  "sessiontoken",
  "sessiontokens",
  "authtoken",
  "authtokens",
  "csrftoken",
  "csrftokens",
  "xsrftoken",
  "xsrftokens",
  "apikey",
  "apikeys",
  "clientsecret",
  "clientsecrets",
  "secretkey",
  "secretkeys",
  "privatekey",
  "privatekeys",
  "sshkey",
  "sshkeys",
  "signingkey",
  "signingkeys",
  "encryptionkey",
  "encryptionkeys",
  "masterkey",
  "masterkeys",
  "sessionid",
  "sessionids",
  "password",
  "passwords",
  "passwd",
  "token",
  "tokens",
  "secret",
  "secrets",
  "authorization",
  "authheader",
  "authheaders",
  "cookie",
  "cookies",
  "setcookie",
  "bearer",
  "bearers",
  "credential",
  "credentials",
  "secretref",
  "secretrefs",
  "jwt",
  "jwts",
  "operationproof",
  "resetproof",
  "newidentityproof",
  "verificationproof",
  "initiatorproof",
  "refreshproof",
  "codeverifier",
  "codeverifiers",
  "passcode",
  "passcodes",
  "otp",
  "otps",
  "xauthtoken",
  "xapikey",
];

/** Compact substrings denied in unknown field names (catches compound & pluralized credentials). */
export const SENSITIVE_CREDENTIAL_KEY_SUBSTRINGS: readonly string[] = [
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "sessiontoken",
  "authtoken",
  "csrftoken",
  "xsrftoken",
  "apikey",
  "clientsecret",
  "secretkey",
  "privatekey",
  "sshkey",
  "signingkey",
  "encryptionkey",
  "masterkey",
  "sessionid",
  "password",
  "authorization",
];

/** CamelCase / separator-split tokens denied in unknown field names. */
export const SENSITIVE_CREDENTIAL_KEY_TOKENS: readonly string[] = [
  "token",
  "tokens",
  "secret",
  "secrets",
  "password",
  "passwords",
  "passwd",
  "authorization",
  "privatekey",
  "clientsecret",
  "apikey",
  "sshkey",
  "signingkey",
  "credential",
  "credentials",
  "cookie",
  "cookies",
  "bearer",
  "bearers",
  "passcode",
  "passcodes",
  "otp",
  "otps",
  "jwt",
  "jwts",
  "proof",
  "proofs",
];

/** Identity/authority spoofing and personal-memory/local-asset keys denied on Team DTO boundaries. */
export const SENSITIVE_TEAM_KEY_EXACT: readonly string[] = [
  "userid",
  "actoruserid",
  "owneruserid",
  "subjectuserid",
  "publisheruserid",
  "reviewedby",
  "createdby",
  "updatedby",
  "changedby",
  "tenantid",
  "spaceid",
  "role",
  "myrole",
  "grants",
  "permissions",
  "attachments",
  "personalmemory",
  "personalmemoryref",
  "personalmemoryrefs",
  "memory",
  "memoryref",
  "memoryrefs",
  "personalasset",
  "personalkey",
  "directorygrant",
  "localdirectorygrant",
  "externalsession",
  "directory",
  "localpath",
  "filepath",
  "appearance",
  "promptoverrides",
  "blueprints",
  "judgmentrules",
  "personsettings",
  "shelf",
  "sourceref",
  "sourcerefs",
];

const CREDENTIAL_EXACT_SET: ReadonlySet<string> = new Set(SENSITIVE_CREDENTIAL_KEY_EXACT);
const CREDENTIAL_TOKEN_SET: ReadonlySet<string> = new Set(SENSITIVE_CREDENTIAL_KEY_TOKENS);
export const SENSITIVE_TEAM_KEY_EXACT_SET: ReadonlySet<string> = new Set(SENSITIVE_TEAM_KEY_EXACT);

/** Normalized case-insensitive detector for credential/proof keys (plus optional domain exact keys). */
export function isSensitiveKey(key: string, extraExact?: ReadonlySet<string>): boolean {
  const compact = key.toLowerCase().replace(/[^a-z0-9]/gu, "");
  if (
    CREDENTIAL_EXACT_SET.has(compact) ||
    extraExact?.has(compact) === true ||
    compact.endsWith("proof") ||
    compact.endsWith("proofs")
  ) {
    return true;
  }
  if (SENSITIVE_CREDENTIAL_KEY_SUBSTRINGS.some((needle) => compact.includes(needle))) {
    return true;
  }
  const tokens = key
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/gu)
    .filter(Boolean);
  return tokens.some((token) => CREDENTIAL_TOKEN_SET.has(token));
}

function visitSensitiveKeys(
  value: unknown,
  depth: number,
  seen: Set<object>,
  cleanAtDepth: Map<object, number>,
  extraExact?: ReadonlySet<string>,
): boolean {
  // R8: L5 physical recursion bound matching sync-journal and server/src/validation.rs (100).
  if (depth > SENSITIVE_KEY_MAX_DEPTH) return true;
  if (value === null || typeof value !== "object") return false;
  if (seen.has(value)) return true;
  const verifiedDepth = cleanAtDepth.get(value);
  if (verifiedDepth !== undefined && depth <= verifiedDepth) return false;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.some((item) => visitSensitiveKeys(item, depth + 1, seen, cleanAtDepth, extraExact))) {
        return true;
      }
    } else {
      const record = value as Record<string, unknown>;
      if (
        Object.keys(record).some(
          (key) =>
            isSensitiveKey(key, extraExact) ||
            visitSensitiveKeys(record[key], depth + 1, seen, cleanAtDepth, extraExact),
        )
      ) {
        return true;
      }
    }
  } finally {
    seen.delete(value);
  }
  cleanAtDepth.set(value, depth);
  return false;
}

/**
 * Recursively checks whether `value` contains any sensitive key, failing closed on cycles or
 * nesting deeper than `SENSITIVE_KEY_MAX_DEPTH` while accepting benign DAG shared references.
 */
export function containsSensitiveKey(value: unknown, extraExact?: ReadonlySet<string>): boolean {
  return visitSensitiveKeys(value, 0, new Set<object>(), new Map<object, number>(), extraExact);
}

/** Team DTO boundary detector combining core credential/proof keys with team spoofing/personal-asset keys. */
export function isSensitiveTeamKey(key: string): boolean {
  return isSensitiveKey(key, SENSITIVE_TEAM_KEY_EXACT_SET);
}

/** Recursive Team DTO boundary sensitive-key detector with depth cap and DAG backtracking. */
export function containsSensitiveTeamKey(value: unknown): boolean {
  return containsSensitiveKey(value, SENSITIVE_TEAM_KEY_EXACT_SET);
}
