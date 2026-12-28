# Notifications (what the person is told)

**In plain words:** everything that wants to tell the person something (a plugin's reminder, a finished piece of work, a connection that needs a new sign-in) says it here. The platform keeps one record of it, tells it once, as strongly as the person chose for its kind, and takes it away when it is over.

**Authoritative package description:** [`horizontal/notifications/README.md`](../../horizontal/notifications/README.md) (package name `@molis-ai/molis-work-service-notifications`).

## Provides

- `Notifications`: `post` says something happened, `close` says it was seen, put away or is over, `told` answers whether an occurrence was ever told, `current` lists what counts now and `earlier` the rest, `later` and `putOff` put something off, `claimBanners` gives each banner to one window. `choose` keeps the level of a kind, `changeQuiet` checks a quiet time and keeps it. The tables are `notifications` and `notification_settings` in the Home block `home` ([HOME-DATA.md](../system/HOME-DATA.md)).
- A plugin declares its kinds in the Manifest (`notifications.channels`) and says things through `services.notifications` ([how](../platform/PLUGIN-DEVELOPMENT.md#telling-the-person-something-notifications)).
- `PersonNotices`: the kinds the platform has of its own (`OWN_KINDS`), and saying one of those or one a plugin declared. Who says what, and when, is the Host's: [`apps/local-host/src/notifications`](../../apps/local-host/src/notifications).

- The windows and the desktop shell show the same ones: a window's banner and the system's are claimed the same way, and the number beside 通知 and the one on the Dock are one rule (`countsOnBadge`). One about an object is in front of the person only while they have that object open: on the page whose list it merely stands in, its banner and the number come as anywhere else. One said in another project than the page's names that project (`space`). How the system shows them: [DESKTOP.md](../platform/DESKTOP.md#3-what-the-desktop-app-does-today).

## Does not own

When something is worth telling, the words, the approval queue, and the pages that show it.

## Current source and requirements

The plan is [125-3a](../../specs/post-anticorruption-roadmap/reference/batches/125.md#batch-125-item-3). What must be refused: [S-notification-source](../system/security-invariants/S-notification-source.md), [S-15](../system/security-invariants/S-15.md).
