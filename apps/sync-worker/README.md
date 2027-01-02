# Cloud Worker (`apps/sync-worker`)

Cloudflare Worker implementing the hosted sync endpoint (D1 + R2) for Molis Work personal and team replication. It verifies tokens, enforces tenant/scope isolation, persists encrypted/structured sync entries and private attachments, and exposes operational health/accounting endpoints.

## Run locally

`apps/sync-worker/` is a Rust/WASM Cloudflare Worker (`Cargo.toml`, `name = "molis-work-sync"`; it has no `package.json` and is not a pnpm workspace package). Build and run it locally with:

```bash
node apps/sync-worker/build.mjs
npx wrangler dev --config apps/sync-worker/wrangler.jsonc
```

Local runs use Wrangler's isolated D1/R2 emulation; never point local tests at production bindings.

## Deployment and configuration

- **Test deployment**: Configure staging D1/R2 bindings and secrets through Wrangler secrets (never commit keys or put secrets in `wrangler.jsonc`).
- **Production deployment**: Preparation only — deploying, rotating production keys, or running destructive D1/R2 migrations requires explicit user approval.
- **D1 baseline and accounting**. Initialize a fresh D1 with the ordered files in `server/migrations/`. The files include plain `CREATE` and `ALTER` statements. Replaying them against an existing database can fail. Storage/request accounting tracks tenant/device usage without storing plaintext private content in telemetry.

### Read-only D1 release check

From the repository root on Node 24, compare a local SQLite snapshot or the result of a single metadata query. The checker builds the expected schema in memory from the same ordered SQL files, currently 0001–0006. It never executes those files on the target or runs SQL received from the target.

```sh
node apps/sync-worker/check-d1-schema.mjs --sqlite /path/to/snapshot.sqlite
node apps/sync-worker/check-d1-schema.mjs --sql --with-migrations
node apps/sync-worker/check-d1-schema.mjs --stdin --with-migrations < result.json
```

For an approved D1 target, use the second command's SELECT as the sole query in Wrangler `d1 execute` with `--json`. Pass that output to the third command. Verify the target database and environment independently. For a database initialized without Wrangler's `d1_migrations` ledger, omit `--with-migrations` on both commands. The flag also works with `--sqlite` and checks file names in execution order.

The check compares the `sync_schema` version and every declared table (including columns and constraints), index, view and trigger. It ignores SQLite internals, D1 metadata tables and SQL comments and spacing outside quoted text. Other definition differences require inspection, even when the version and migration history match. For example, earlier copies of 0001, 0003 and 0004 can lack retirement triggers that 0006 never adds.

Exit 0 means the selected checks matched, 1 reports missing, changed or unexpected objects, and 2 indicates an invalid input or a failed check. Stop on any failure, including a query error from a missing version table. Preserve the existing database and its paired R2 bucket. This checks neither business data nor pricing seeds, credentials, bindings or scheduled operations. A successful `/health` response does not validate D1.

## Delivered boundaries

- **Private attachment protocol**: Content-addressed/scoped object keys enforce tenant and project isolation before returning bytes; uploads and downloads stream within explicit size limits and reject mismatched digests or unauthorized scopes.
- **Retention and operations**: Expired/tombstoned records follow configured retention rules; destructive purges are explicit and reversible only within the backup window.
- **Tenant & policy isolation**: Caller identity comes solely from verified session/token claims, never from request body fields.

## Operational acceptance and recovery

- **Free-plan release blocker**: Monitor Worker CPU, D1 row reads/writes, and R2 operations against plan quotas before lifting beta limits.
- **Observability without private content**: Logs record status codes, request IDs, tenant/device hashes, and operational counters — never prompts, notes, attachments, or credentials.
- **Matched D1/R2 backup and restore**: D1 metadata and R2 object blobs must be backed up and restored as a matched pair so dangling references or orphan blobs are avoided.
- **Credentials and escalation**: Store signing secrets and API keys exclusively in Worker secrets/Host keychain. On suspected exposure, revoke and rotate before restoring write traffic.

## Verification

```bash
node --test apps/sync-worker/test.mjs apps/sync-worker/*.test.mjs
```

(Runs `test.mjs` plus the 18 `*.test.mjs` domain/protocol suites in `apps/sync-worker/`.)

For contract rules and replication invariants, see [modules/sync-replication/README.md](../../modules/sync-replication/README.md), [docs/system/PACKAGE-BOUNDARIES.md](../../docs/system/PACKAGE-BOUNDARIES.md), and [docs/SSOT-MATRIX.md](../../docs/SSOT-MATRIX.md).
