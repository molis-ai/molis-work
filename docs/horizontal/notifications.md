# Notifications (what the person is told)

**In plain words:** everything that wants to tell the person something (a plugin's reminder, a finished piece of work, a connection that needs a new sign-in) says it here. The platform keeps one record of it, tells it once, and takes it away when it is over.

**Authoritative package description:** [`horizontal/notifications/README.md`](../../horizontal/notifications/README.md) (package name `@molis-ai/molis-work-service-notifications`).

## Provides

- `Notifications`: `post` says something happened, `close` says it was seen, put away or is over, `told` answers whether an occurrence was ever told, `unseen` lists what is still news. The table is `notifications` in the Home block `home` ([HOME-DATA.md](../system/HOME-DATA.md)).
- The kinds the platform has, and who says what, are the Host's: [`apps/local-host/src/notifications`](../../apps/local-host/src/notifications).

## Does not own

When something is worth telling, the words, the approval queue, and the pages that show it.

## Current source and requirements

The plan is [125-3a](../../specs/post-anticorruption-roadmap/reference/batches/125.md#batch-125-item-3). The person's own levels, the Settings page and what plugins declare come in its later PRs.
