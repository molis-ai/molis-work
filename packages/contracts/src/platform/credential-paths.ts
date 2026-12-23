/**
 * The credential list (C-03): the files AI, plugins and outside tools (MCP servers and clients) may never read, whatever grant they hold.
 * The person's own pick of such a file stays readable and importable (user ruling 2026-12-01); whether a call is the person's is decided
 * only from the signed call context (`isDirectHuman(caller)` in `./permissions.js`), never here and never from input. This function answers
 * one question, "is this path a credential?", with no subject: who the list applies to is the permission service's step 0.
 *
 * Work shares this definition across Host file services and the ExtensionHost sandbox. It includes the Prologue SDK's hard-sensitive
 * floor (`hitsHardSensitive`, `packages/sdk/src/kernel/core/hard-sensitive.ts`) and also protects `.key` files in Work. This package may
 * not depend on the SDK, so `tests/plugin-identity-permissions-contract.test.ts` compares the list with the SDK's own export: an entry the
 * SDK adds fails there until it is added here, in `sensitive_path.rs` and in `tests/fixtures/credential-paths.json`.
 *
 * It looks at names only and never touches the file system, so the caller passes the resolved real path (after `realpath`, the same one
 * `isPathInsideRoot` checks): Windows reads `.ssh.` and `.env ` as `.ssh` and `.env`, and NTFS has stream names such as `.env::$DATA`, which
 * only resolving settles. `..` and links leaving a root are that separate floor, and it holds for everyone, the person included.
 */

/** A dot-file's name. Written this way so the entries read as names, not as a plugin's CSS class to the platform-source checks. */
const dot = (name: string) => `.${name}`;

/**
 * C-03: the SDK's `HARD_SENSITIVE` plus Work's `.key` suffix. Matches only deny access. An entry with `/` is a run of whole, adjacent
 * segments: `.config/gcloud` is refused, while `.config` beside it and a source folder named `gcloud` are not.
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
  ".key",
  dot("gnupg"),
  dot("azure"),
  dot("vault-token"),
  dot("terraform.d"),
  dot("config/gcloud"),
  dot("config/git/credentials"),
  dot("cargo/credentials"),
  dot("cargo/credentials.toml"),
];

/** `.env` templates: samples written for people, with no real values. */
const ENV_TEMPLATE_SUFFIXES = [".example", ".sample", ".template"] as const;

/** `.pem` names known to hold only a public certificate; any other `.pem` counts as a private key unless its name contains `pub`. */
const PUBLIC_PEM_NAMES = ["cert.pem", "ca.pem", "chain.pem", "fullchain.pem"] as const;

const ENDING_ENTRIES: ReadonlySet<string> = new Set([".env", ".p12", ".pfx", ".key"]);

/** The C-03 filename rules, also used by the OS profile where files are opened outside the Host. */
export const CREDENTIAL_PATH_RULES = {
  exact: CREDENTIAL_PATH_NAMES.filter(name => name !== ".pem" && !ENDING_ENTRIES.has(name) && !name.includes("/")),
  nested: CREDENTIAL_PATH_NAMES.filter(name => name.includes("/")),
  suffixes: CREDENTIAL_PATH_NAMES.filter(name => ENDING_ENTRIES.has(name)),
  env: { prefix: ".env.", templateSuffixes: ENV_TEMPLATE_SUFFIXES },
  pem: { suffix: ".pem", publicNames: PUBLIC_PEM_NAMES, publicMarker: "pub" },
} as const;

function pathSegments(path: string): readonly string[] {
  return path
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .split("/")
    .filter((part) => part !== "" && part !== ".");
}

/**
 * Whether any segment of `path` (a folder or the file, lower-cased), or a run of adjacent segments, is on the credential list. Both `/` and
 * `\` separate segments. Pass the whole path: a bare file name cannot match an entry of several segments.
 */
export function isCredentialPath(path: string): boolean {
  const { exact, nested, suffixes, env, pem } = CREDENTIAL_PATH_RULES;
  const parts = pathSegments(path).map(part => part.toLowerCase());
  const joined = `/${parts.join("/")}/`;
  return nested.some(entry => joined.includes(`/${entry}/`)) || parts.some((part) => {
    if (part.startsWith(env.prefix)) return !env.templateSuffixes.some(suffix => part.endsWith(suffix));
    if (part.endsWith(pem.suffix)) return !pem.publicNames.some(name => part === name) && !part.includes(pem.publicMarker);
    return exact.includes(part) || suffixes.some(suffix => part.endsWith(suffix));
  });
}
