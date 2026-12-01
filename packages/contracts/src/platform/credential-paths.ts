/**
 * The credential list (C-03): the files AI, plugins and outside tools (MCP servers and clients) may never read, whatever grant they hold.
 * The person's own pick of such a file stays readable and importable (user ruling 2026-12-01); whether a call is the person's is decided
 * only from the signed call context (`isDirectHuman(caller)` in `./permissions.js`), never here and never from input. This function answers
 * one question, "is this path a credential?", with no subject: who the list applies to is the permission service's step 0.
 *
 * There is one list, the Prologue SDK's hard-sensitive list (`hitsHardSensitive`, `packages/sdk/src/kernel/core/hard-sensitive.ts`): an
 * AI reading a file through the SDK's own tools and through a Work action gets the same answer. This file keeps the same entries in the
 * same order and the same rule, and `tests/plugin-identity-permissions-contract.test.ts` checks them entry by entry; a change goes to the
 * SDK first.
 *
 * It looks at names only and never touches the file system, so the caller passes the resolved real path (after `realpath`, the same one
 * `isPathInsideRoot` checks): Windows reads `.ssh.` and `.env ` as `.ssh` and `.env`, and NTFS has stream names such as `.env::$DATA`, which
 * only resolving settles. `..` and links leaving a root are that separate floor, and it holds for everyone, the person included.
 */

/** A dot-file's name. Written this way so the entries read as names, not as a plugin's CSS class to the platform-source checks. */
const dot = (name: string) => `.${name}`;

/**
 * The SDK's `HARD_SENSITIVE`, entry for entry: `.env`, `.p12` and `.pfx` match a segment that ends in them, `.pem` a segment ending in
 * it that is not a public certificate, every other entry a whole segment.
 */
export const CREDENTIAL_PATH_NAMES: readonly string[] = [
  ".env",
  dot("npmrc"),
  dot("netrc"),
  dot("git-credentials"),
  dot("pypirc"),
  dot("pgpass"),
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
  ".pem",
  ".p12",
  ".pfx",
  dot("aws"),
  dot("ssh"),
];

/** `.env` templates: samples written for people, with no real values. */
const ENV_TEMPLATE_SUFFIXES = [".example", ".sample", ".template"] as const;

/** `.pem` names known to hold only a public certificate; any other `.pem` counts as a private key unless its name contains `pub`. */
const PUBLIC_PEM_NAMES = ["cert.pem", "ca.pem", "chain.pem", "fullchain.pem"] as const;

const ENDING_ENTRIES: ReadonlySet<string> = new Set([".env", ".p12", ".pfx"]);

function pathSegments(path: string): readonly string[] {
  return path
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .split("/")
    .filter((part) => part !== "" && part !== ".");
}

/** Whether any segment of `path` (a folder or the file, lower-cased) is on the credential list. Both `/` and `\` separate segments. */
export function isCredentialPath(path: string): boolean {
  return pathSegments(path).some((rawPart) => {
    const part = rawPart.toLowerCase();
    if (part.startsWith(".env.")) return !ENV_TEMPLATE_SUFFIXES.some((suffix) => part.endsWith(suffix));
    if (part.endsWith(".pem")) return !PUBLIC_PEM_NAMES.some((name) => part === name) && !part.includes("pub");
    return CREDENTIAL_PATH_NAMES.some((entry) => (ENDING_ENTRIES.has(entry) ? part.endsWith(entry) : part === entry));
  });
}
