// 125-3b: what the desktop shell shows through the system: the banners no window took, the number on the Dock, and what is still up.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import type { PersonNotification } from "@molis-ai/molis-work-contracts/services/notifications";
import { personNotifications, systemNotifications, withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { noticeFrom, noticePlace } from "../apps/workbench/dist/notification-parts.js";
import { openTestHome } from "./fixtures/test-home.js";

const NOW = Date.parse("2026-12-24T10:00:00.000Z");
let made = 0;
const notice = (more: Partial<PersonNotification>): PersonNotification => ({
  notification_id: `n${++made}`, owner_id: "system.platform", channel_id: "confirm", partition_id: null, level: "strong", unseen: true,
  arrived_at: "2026-12-24T09:59:50.000Z", from: "平台", kind: "待确认的事", text: { literal: "发出这封信？" }, banner: false, ...more,
});
const shown = (...items: PersonNotification[]) => systemNotifications({ items, put_off: [] }, NOW);

test("the number is what interrupts until it is seen, or done when it waits; only what is not seen stays up", async () => {
  const fresh = notice({}), waits = notice({ unseen: false, waits: true });
  const answer = await shown(fresh, waits, notice({ unseen: false }), notice({ level: "gentle" }), notice({ level: "silent" }));
  assert.deepEqual([answer.badge, answer.standing, answer.banners], [2, [fresh.notification_id], []]);
});

test("a banner says what the notification says, in whose name and in which project", async () => {
  const [mine] = (await shown(notice({ banner: true, partition_id: "personal" }))).banners;
  assert.deepEqual([mine!.title, mine!.subtitle, mine!.body, mine!.partition_id], ["发出这封信？", "平台 · 待确认的事", "", "personal"]);
  const [project] = (await shown(notice({ banner: true, partition_id: "river", space: "河岸放映会", kind: undefined, detail: { literal: "给场地方" } }))).banners;
  assert.deepEqual([project!.subtitle, project!.body], ["河岸放映会 · 平台", "给场地方"]);
});

test("one that has just arrived is left to the windows first; the shell is told when to ask again", async () => {
  const early = notice({ banner: true, arrived_at: "2026-12-24T09:59:59.500Z" }), due = notice({ banner: true });
  const answer = await shown(early, due);
  assert.deepEqual([answer.banners.map(one => one.notification_id), answer.again_ms, answer.badge], [[due.notification_id], 1000, 2]);
  assert.equal((await shown(due)).again_ms, undefined);
  assert.deepEqual((await shown(notice({ banner: true, unseen: false }))).banners, [], "a window had it in front");
});

test("the Host answers from the person's own notifications, and gives each banner to one taker", async t => {
  const home = await openTestHome(t), read = async () => (await (await fetch(`${home.origin}/api/notifications/system`, { headers: { "x-molis-work-control-token": home.controlToken } })).json()) as Awaited<ReturnType<typeof shown>>;
  withPersonNotices(home.home, true, notices => { notices.raise("stuck", null, { text: { literal: "Not sent" } }, "one"); notices.all.choose({ owner_id: "system.platform", channel_id: "stuck" }, "strong"); notices.raise("stuck", null, { text: { literal: "Not sent either" } }, "two"); });
  const first = await read();
  assert.equal(first.badge, 1, "turning a kind up leaves what came before as it was");
  assert.ok(first.banners.length === 0 && first.again_ms! > 0);
  withPersonNotices(home.home, false, ({ all }) => all.claimBanners(first.standing));
  await new Promise(resolve => setTimeout(resolve, first.again_ms! + 20));
  const next = await read();
  assert.deepEqual([next.badge, next.banners, next.again_ms], [1, [], undefined], "a window took it");
});

test("a quiet time on some pages is told with those pages, since the Host does not know which one is in front; one on every page holds the banner back", async t => {
  const home = await mkdtemp(join(tmpdir(), "system-notices-quiet-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const marks = () => personNotifications(home, () => undefined).items.map(({ banner, held, quiet_on }) => ({ banner, held, quiet_on }));
  const quiet = { except: [], enabled: true, created_at: new Date().toISOString() };
  withPersonNotices(home, true, notices => {
    notices.all.choose({ owner_id: "system.platform", channel_id: "stuck" }, "strong");
    notices.raise("stuck", null, { text: { literal: "Not sent" } }, "one");
  });
  assert.deepEqual(marks(), [{ banner: true, held: undefined, quiet_on: undefined }]);
  withPersonNotices(home, false, ({ all }) => all.saveQuietRule({ ...quiet, rule_id: "writing", kind: "places", surfaces: ["pages"] }));
  assert.deepEqual(marks(), [{ banner: true, held: undefined, quiet_on: ["pages"] }]);
  withPersonNotices(home, false, ({ all }) => all.saveQuietRule({ ...quiet, rule_id: "pause", kind: "pause" }));
  assert.deepEqual(marks(), [{ banner: false, held: true, quiet_on: undefined }]);
});

test("a notification names the project it was said in, and the person's own space has no name", async t => {
  installHostUiText();
  const home = await mkdtemp(join(tmpdir(), "system-notices-project-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const river = await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "河岸放映会", actor_id: "user" }));
  withPersonNotices(home, true, notices => { for (const [space, key] of [[river.project_id, "one"], [PERSONAL_SPACE_PROJECT_ID, "two"], [null, "three"]] as const) notices.raise("stuck", space, { text: { literal: key } }, key); });
  const items = personNotifications(home, () => undefined).items;
  assert.deepEqual(Object.fromEntries(items.map(one => [(one.text as { literal: string }).literal, one.space])), { one: "河岸放映会", two: undefined, three: undefined });
  assert.deepEqual([noticePlace(items.find(one => one.space)!), noticePlace(items.find(one => one.space)!, river.project_id)], [`河岸放映会 · ${noticeFrom(items[0]!)}`, noticeFrom(items[0]!)], "on its own project's page it goes without");
});
