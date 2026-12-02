# Molis Work cloud server

This Rust library owns the personal sync protocol and its D1 and R2 storage. The Cloudflare Worker registers the fetch and scheduled event handlers in [apps/sync-worker](../apps/sync-worker/README.md).

## Development requirements

Keep D1 migrations in `migrations/`. Run formatting and WASM Clippy against `Cargo.toml`, then build and run the Worker integration tests in `examples/personal-sync-tools`. See the [sync module](src/sync/README.md) for storage invariants. Desktop discussion and continuity belong to [local-collab](../modules/local-collab/README.md).
