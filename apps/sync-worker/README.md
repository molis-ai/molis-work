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
- **D1 baseline and accounting**: Schema initialization is idempotent; storage/request accounting tracks tenant/device usage without storing plaintext private content in telemetry.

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
