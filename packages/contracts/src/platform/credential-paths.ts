/**
 * The credential list (C-03): the files AI, plugins and outside tools (MCP servers and clients) may never read, whatever grant they hold.
 * The person's own pick of such a file stays readable and importable (user ruling 2026-12-01); whether a call is the person's is decided
 * only from the signed call context (`isDirectHuman(caller)` in `./permissions.js`), never here and never from input. This function answers
 * one question, "is this path a credential?", with no subject: who the list applies to is the permission service's step 0.
 *
 * It looks at names only and never touches the file system. `..` and links leaving a root are a separate floor (`isPathInsideRoot`) that
 * holds for everyone, the person included.
 *
 * The list is 15 entries: 11 exact names and 4 endings. The person named `.ssh`, the SSH keys and `.env`; the rest follow the upstream
 * `hitsHardSensitive` list. A path is a credential when any one of its segments (a folder or the file, lower-cased) matches.
 */

/** Exact segment names. */
const CREDENTIAL_NAMES: ReadonlySet<string> = new Set([
  // Upstream: an npm registry publish token.
  ".npmrc",
  // Upstream: plain-text logins for FTP and HTTP tools.
  ".netrc",
  // Upstream: Git's plain-text credential store.
  ".git-credentials",
  // Upstream: a PyPI upload token.
  ".pypirc",
  // Upstream: PostgreSQL passwords in plain text.
  ".pgpass",
  // Named by the person: SSH private keys under their default names.
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
  // Upstream: AWS access keys.
  ".aws",
  // Named by the person: the SSH folder, at any depth.
  ".ssh",
]);

/** Public certificate names that end in `.pem` but hold no private key. */
const PUBLIC_PEM_NAMES: ReadonlySet<string> = new Set(["cert.pem", "ca.pem", "chain.pem", "fullchain.pem"]);

/** `.env.<anything>` files that are templates, not secrets. */
const ENV_TEMPLATE_ENDINGS = [".example", ".sample", ".template"] as const;

function isCredentialSegment(segment: string): boolean {
  if (CREDENTIAL_NAMES.has(segment)) return true;
  // Named by the person: `.env`, and upstream: any segment ending in it (`prod.env`), the same kind of environment-secret file.
  if (segment.endsWith(".env")) return true;
  if (segment.startsWith(".env.")) return !ENV_TEMPLATE_ENDINGS.some((ending) => segment.endsWith(ending));
  // Upstream: PKCS#12 bundles carry a private key.
  if (segment.endsWith(".p12") || segment.endsWith(".pfx")) return true;
  // Upstream: a `.pem` is a private key unless it is a public certificate name or names itself public.
  if (segment.endsWith(".pem")) return !PUBLIC_PEM_NAMES.has(segment) && !segment.includes("pub");
  return false;
}

/**
 * Whether `path` names a credential. A leading `~` is expanded with `options.home`; `home` does not limit the check to the Home folder, so a
 * `.ssh` anywhere counts. Both `/` and `\` separate segments; empty and `.` segments are ignored.
 */
export function isCredentialPath(path: string, options: { readonly home: string }): boolean {
  const expanded = path === "~" || path.startsWith("~/") || path.startsWith("~\\") ? `${options.home}${path.slice(1)}` : path;
  return expanded
    .split(/[\\/]/)
    .filter((segment) => segment !== "" && segment !== ".")
    .some((segment) => isCredentialSegment(segment.toLowerCase()));
}
