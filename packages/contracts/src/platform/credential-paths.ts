/**
 * The credential list (C-03): the files AI, plugins and outside tools (MCP servers and clients) may never read, whatever grant they hold.
 * The person's own pick of such a file stays readable and importable (user ruling 2026-12-01); whether a call is the person's is decided
 * only from the signed call context (`isDirectHuman(caller)` in `./permissions.js`), never here and never from input. This function answers
 * one question, "is this path a credential?", with no subject: who the list applies to is the permission service's step 0.
 *
 * It looks at names only and never touches the file system, so the caller passes the resolved real path (after `realpath`, the same one
 * `isPathInsideRoot` checks): Windows reads `.ssh.` and `.env ` as `.ssh` and `.env`, and NTFS has stream names such as `.env::$DATA`, which
 * only resolving settles. `..` and links leaving a root are that separate floor, and it holds for everyone, the person included.
 *
 * The list is 15 entries: 7 exact names, 4 SSH key prefixes and 4 endings. The person named `.ssh`, the SSH keys and `.env`; the rest follow
 * the upstream `hitsHardSensitive` list, made stricter in two places (a key with a suffix such as `id_rsa_ci`, and a `.pem` whose name only
 * contains "pub"). A path is a credential when any one of its segments (a folder or the file, lower-cased) matches.
 */

/** Exact segment names, all dot-files: written here without the leading dot, which `isCredentialSegment` requires. */
const CREDENTIAL_DOTFILE_NAMES: ReadonlySet<string> = new Set([
  // Upstream: an npm registry publish token.
  "npmrc",
  // Upstream: plain-text logins for FTP and HTTP tools.
  "netrc",
  // Upstream: Git's plain-text credential store.
  "git-credentials",
  // Upstream: a PyPI upload token.
  "pypirc",
  // Upstream: PostgreSQL passwords in plain text.
  "pgpass",
  // Upstream: AWS access keys.
  "aws",
  // Named by the person: the SSH folder, at any depth.
  "ssh",
]);

/**
 * Named by the person: SSH private keys. A key often carries a suffix (`id_ed25519_work`, a deploy key `id_rsa_ci`), so the default name
 * is a prefix; only the public half (`.pub`) is not a credential.
 */
const SSH_KEY_PREFIXES = ["id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"] as const;

/**
 * A `.pem` that names itself public: `pub` or `public` as its last word (`server-pub.pem`, `pub.pem`, `key.public.pem`). A word earlier in
 * the name does not count (`pub-signing-key.pem` may be a publishing key), nor does a longer word (`publisher-key.pem`).
 */
const PUBLIC_PEM_NAME = /(^|[._-])pub(lic)?\.pem$/u;

/** Public certificate names that end in `.pem` but hold no private key. */
const PUBLIC_PEM_NAMES: ReadonlySet<string> = new Set(["cert.pem", "ca.pem", "chain.pem", "fullchain.pem"]);

/** `.env.<anything>` files that are templates, not secrets. */
const ENV_TEMPLATE_ENDINGS = [".example", ".sample", ".template"] as const;

function isCredentialSegment(segment: string): boolean {
  if (segment.startsWith(".") && CREDENTIAL_DOTFILE_NAMES.has(segment.slice(1))) return true;
  if (SSH_KEY_PREFIXES.some((prefix) => segment.startsWith(prefix))) return !segment.endsWith(".pub");
  // Named by the person: `.env`, and upstream: any segment ending in it (`prod.env`), the same kind of environment-secret file.
  if (segment.endsWith(".env")) return true;
  if (segment.startsWith(".env.")) return !ENV_TEMPLATE_ENDINGS.some((ending) => segment.endsWith(ending));
  // Upstream: PKCS#12 bundles carry a private key.
  if (segment.endsWith(".p12") || segment.endsWith(".pfx")) return true;
  // Upstream: a `.pem` is a private key unless it is a public certificate name or names itself public.
  if (segment.endsWith(".pem")) return !PUBLIC_PEM_NAMES.has(segment) && !PUBLIC_PEM_NAME.test(segment);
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
