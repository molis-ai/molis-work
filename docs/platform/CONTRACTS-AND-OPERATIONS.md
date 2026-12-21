# Contracts and Operations

## Contracts

`@molis-ai/molis-work-contracts` is the only package that carries public protocols. It exposes types and schemas through the `modules/*`, `services/*` and `platform/*` subpaths. One distributed package does not mean one catch-all protocol: each owner keeps its own API, event and schema version.

- Before 1.0 there is no legacy data, no migration and no read-time compatibility: contracts and storage read and write only the current v1 values, and no older version is parsed.

## Observability

There is no tracing: a call's call records and its log lines are matched by the same call id. Each business owner defines what success and failure mean. Secrets and private session content must not enter logs by default.

## In this repository

For the read-compatibility process after the public 1.0 release, see [Contract changes](../system/CONTRACT-CHANGES.md).

The rules in this section bind only code inside the molis-work repository.

**The contracts package.**

- No root barrel may re-export every type.
- A change to a contract updates the v1 baseline and every consumer in the repository in place.
- Contracts do not depend on business implementations, databases, the network, apps or plugins.

**Host logging.** `packages/observability` has not been created yet (`absent`). The Host logs in exactly one way: `hostLog` (`packages/host-base/src/host-log.ts`) writes each entry as one line of JSON to stderr, carrying the id of the call it belongs to. Errors keep only their name and code; fields keep only numbers, booleans, null and key-like strings, and anything else is written as `"[omitted]"`. "Key-like" is only a shape check, not secret detection, so callers put in only ids, enums and counts they chose themselves.

### Test Kit

The root entry of [Test Kit](../../packages/test-kit/README.md) exports `createIsolatedPluginHarness`. Unit tests of a single plugin or module install by default only the `plugins` passed in explicitly, and declare the doubles they need with `stubs`. Real collaboration across plugins uses the Host fixtures described below instead. Other entries of the package include the package boundary rules (`boundaries.ts`, root entry), launching headless Chrome and driving it through DevTools (subpath `/browser`: finding Chrome, starting and closing it, commands, in-page waits, clicks, filling), and a client for the local Host's HTTP management interface (subpath `/local-host-http`: it carries the request headers the Host's gate requires; granting, revoking, creating projects and installing plugins go through the interfaces the settings page uses, and grants are ordered by declared dependencies). Test tools such as a deterministic clock and fake capabilities still live in the individual tests and have not moved in yet. Assembling the Host, grants and projects requires importing the Host, which the package boundary rules forbid Test Kit to do, so that assembly stays in `tests/fixtures/` (`serveTestHost` and `openTestHome` in `test-home.ts`). Tests use them to grant access the way a person does on the settings page, never by writing grant files directly. Business fixtures and business conclusions stay in their own Module or plugin, so that Test Kit does not become a shared business implementation.

### Guardrails

Checks are in place for public entry points, deep imports, cross-store access, plugin implementations, app databases, dependency cycles and consistency of the contract list. Each vertical goal is also responsible for its own evidence of real behavior, errors, persistence, recovery and end-to-end runs.
