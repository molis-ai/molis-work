import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginEarlierKept, PluginEarlierRows, PluginInUseBy } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { PLUGIN_STUDIO_PERMISSIONS, PLUGIN_STUDIO_PROVIDER_ID, type StudioBuildResult, type StudioQaState, type StudioRemovalsAsked, studioQaVerdict } from "@molis-ai/molis-work-plugin-studio";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { pluginCallUnderWay } from "../apps/local-host/dist/extension-host/extension-host.js";
import { person } from "./fixtures/home-sandbox.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { changing, HOME, SECOND, type Sheet, SHORT } from "./fixtures/studio-change.js";
import { library, type Money, rowsIn, SPENT } from "./fixtures/studio-money.js";
import { declaredAction } from "./fixtures/studio-manifest.js";
import { until } from "./fixtures/studio-world.js";
import { teamHome } from "./fixtures/team-home.js";

// Changing a plugin the person uses (batch 114-4 ④): what the sheet refuses (S-package-install-sheet), what may go only with their word and who reads how a
// version did with their data (S-studio-sandbox-contained), and who reads the rows that stayed behind (S-plugin-earlier-version).

const slow = { timeout: 300_000 };
/** Everybody who is not the person at the Studio's own page. */
const OTHERS = {
  agent: { audience: "agent", principal: simulatedPrincipal("agent") }, workflow: { audience: "workflow", principal: simulatedPrincipal("workflow") }, mcp: { audience: "mcp", principal: simulatedPrincipal("mcp") },
  "another plugin": { audience: "plugin", principal: simulatedPrincipal("plugin") }, "another plugin's page": { calling_plugin_uuid: "a51de7f5-0c6b-4f5d-8f43-0fb7a3c1d001" }, "a program in their name": { principal: { kind: "human", entry: "cli" } },
};

test("S-package-install-sheet a draft of the person's own says what changes, and with something left behind, or untried, there is no putting it in, whatever asks", slow, async t => {
  const h = await changing(t, { actions: [declaredAction("money.pdf", { query: true, permissions: ["money:read"] })], more: `{ capability_id: "money.pdf", handle() { return {}; } },` }), sheet = await h.page(), stands = h.digest();
  await h.build(SHORT);
  const short = await sheet({ operation: "preview", bundle: await h.bundle() });
  assert.equal(short.status, 200, JSON.stringify(short.body));
  assert.deepEqual([short.body.own_work, short.body.tried!.stops.length, short.body.tried!.spaces.map(({ before, after }) => [before, after])], [true, 1, [[5, 4]]]);
  assert.deepEqual(short.body.effects!.removed.map(({ kind, name }) => [kind, name]), [["action", "money.pdf"]]);
  for (const more of [{}, { now: true }]) {
    const refused = await sheet({ operation: "confirm", preview_id: short.body.preview_id, ...more });
    assert.deepEqual([refused.status >= 400, refused.body.code], [true, "actions.precondition_failed"]);
  }
  // Nor by the settings, which ask nobody how it did.
  const by_settings = await h.at("/api/plugin-trust/install/confirm", { preview_id: short.body.preview_id, consent: true });
  assert.equal(by_settings.status >= 400, true, JSON.stringify(by_settings.body));
  assert.equal(h.digest(), stands, "nothing went in");

  // Another package than the one that was tried is not known to be safe, though it is of the same draft.
  await h.build(SECOND);
  const other = structuredClone(await h.bundle()) as unknown as { payload: { manifest: { name: string } } };
  await h.build({ ...SECOND, shown: "id, title, amount, note, currency" });
  const untried = await sheet({ operation: "preview", bundle: other });
  assert.deepEqual([untried.status, untried.body.tried?.stops.length], [200, 1]);
  assert.equal((await sheet({ operation: "confirm", preview_id: untried.body.preview_id })).status >= 400, true);

  const good = await sheet({ operation: "preview", bundle: await h.bundle() });
  assert.deepEqual([good.body.tried!.stops, good.body.tried!.spaces.map(({ before, after }) => [before, after]), good.body.tried!.way_back], [[], [[5, 5]], true]);
  // Only the Studio's own page makes it the person's: the same package from another plugin's page is told as anybody's.
  const elsewhere = await (await h.page(h.maker))({ operation: "preview", bundle: await h.bundle() });
  assert.deepEqual([elsewhere.status, elsewhere.body.own_work, elsewhere.body.tried], [200, undefined, undefined]);
  const done = await sheet<{ plugin_id: string }>({ operation: "confirm", preview_id: good.body.preview_id });
  assert.deepEqual([done.status, done.body.plugin_id], [200, h.id], JSON.stringify(done.body));
  assert.notEqual(h.digest(), stands);
});

test("S-package-install-sheet C-09 a version waits for what is under way, holds nothing meanwhile, and does not go in once the person, the page or the installation is not what it was", slow, async t => {
  const hold = { actions: [declaredAction("money.hold", { permissions: ["money:write"], scheduling: "concurrent" })], more: `{ capability_id: "money.hold", async handle(_caller: any, { ms }: any) { await new Promise(done => setTimeout(done, ms)); return {}; } },` };
  const h = await changing(t, hold), stands = h.digest();
  await h.build({ ...SECOND, ...hold });
  /** A call of theirs that is under way for so long, once it is. */
  const under = async (ms: number) => { const call = h.installed(h.id, "money.hold", { ms }).then(() => "done", () => "ended"); await until(async () => !!await pluginCallUnderWay(h.f.home, h.id)); return { call }; };
  const shown = async (sheet: Awaited<ReturnType<typeof h.page>>) => { const one = await sheet({ operation: "preview", bundle: await h.bundle() }); assert.equal(one.status, 200, JSON.stringify(one.body)); return one.body.preview_id; };
  type Waits = { in_use?: readonly PluginInUseBy[] };

  const first = await h.page(), one = await shown(first), long = await under(60_000);
  const waits = await first<Waits>({ operation: "confirm", preview_id: one });
  assert.deepEqual([waits.status, waits.body.in_use?.map(({ by }) => by), h.digest()], [200, ["person"], stands], JSON.stringify(waits.body));
  // The page closes: what was agreed to there goes in nowhere.
  const waiting = first<Waits>({ operation: "wait", preview_id: one });
  assert.equal((await h.f.request(`${HOME}/api/host/plugin-pages/${first.page_id}`, { method: "DELETE", body: {} })).status < 400, true);
  assert.equal((await waiting).status >= 400, true);
  assert.equal((await first({ operation: "confirm", preview_id: one })).status >= 400, true);
  assert.equal(h.digest(), stands);

  // While it waits the person can turn the plugin off at once; then it is not what they saw.
  const second = await h.page(), two = await shown(second);
  assert.ok((await second<Waits>({ operation: "confirm", preview_id: two })).body.in_use?.length);
  const until_free = second<Waits>({ operation: "wait", preview_id: two });
  const before = Date.now();
  assert.equal((await h.at("/api/plugin-trust/installed/disable", { plugin_id: h.id })).status, 200);
  assert.ok(Date.now() - before < 20_000, "nothing held it up");
  assert.equal(await long.call, "ended");
  assert.deepEqual((await until_free).body.in_use, []);
  const { install_id, installation_generation, manifest_digest } = (await h.row()).uninstall_target!;
  assert.equal((await h.at("/api/plugin-trust/installed/enable", { plugin_id: h.id, expected_installation: { scope: "project", install_id, installation_generation, manifest_digest } })).status, 200);
  assert.equal(h.digest(), stands);

  // Done now, what is under way ends with it; and once it is over by itself, the version goes in as it was agreed to.
  const third = await h.page(), three = await shown(third);
  // Another window has a sheet of its own up, of a later build, and a third was shown before the person signed out and in again.
  await h.build({ ...SECOND, ...hold, shown: "id, title, amount, note, currency" });
  const fourth = await h.page(), four = await shown(fourth);
  const signedIn = async () => {
    const response = await fetch(h.f.origin + HOME + "/"), proof = /<meta name="molis-work-page-session" content="([^"]+)"/u.exec(await response.text())![1]!, cookie = response.headers.getSetCookie().find(one => one.startsWith("molis-work-web-"))!.split(";")[0]!;
    const ask = (method: string, path: string, body?: unknown) => fetch(h.f.origin + path, { method, ...(body ? { body: JSON.stringify(body) } : {}), headers: { origin: h.f.origin, cookie, "x-molis-work-page-session": proof, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID() } });
    return { install: (step: string, body: unknown) => ask("POST", `${HOME}/api/plugin-trust/install/${step}`, body), out: () => ask("DELETE", "/api/web-session") };
  };
  const before_out = await signedIn(), agreed = { preview_id: (await (await before_out.install("preview", { bundle: await h.bundle() })).json() as Sheet).preview_id, consent: true };
  assert.equal(typeof agreed.preview_id, "string");
  assert.equal((await before_out.out()).status, 200);
  const signed_again = await (await signedIn()).install("confirm", agreed);
  assert.deepEqual([signed_again.status, h.digest()], [403, stands], "what they agreed to ended with that session");

  const short = await under(4_000);
  assert.ok((await third<Waits>({ operation: "confirm", preview_id: three })).body.in_use?.length);
  await until(async () => (await third<Waits>({ operation: "wait", preview_id: three })).body.in_use?.length === 0);
  assert.equal(await short.call, "done");
  const done = await third<Waits>({ operation: "confirm", preview_id: three });
  assert.deepEqual([done.status, done.body.in_use], [200, undefined], JSON.stringify(done.body));
  const went_in = h.digest();
  assert.notEqual(went_in, stands);
  // The other window's sheet is about the version that was there, whether it waits or not.
  for (const more of [{}, { now: true }]) assert.equal((await fourth({ operation: "confirm", preview_id: four, ...more })).status >= 400, true);
  assert.equal(h.digest(), went_in);
});

test("S-package-install-sheet S-plugin-earlier-version a page only names the plugin whose version before is shown, and the shell alone reads what stayed behind, for the person who asks", slow, async t => {
  const h = await changing(t), sheet = await h.page();
  const earlier = (body: object = {}) => sheet<{ kept: PluginEarlierKept; target: object }>({ operation: "earlier", plugin_id: h.id, ...body });
  assert.deepEqual([(await earlier({ extra: 1 })).status, (await sheet({ operation: "earlier", plugin_id: "8f1b7e0e-0000-4000-8000-000000000000" })).status >= 400], [400, true]);
  assert.equal((await h.at("/api/host/plugin-page-install", { operation: "earlier", plugin_id: h.id }, { "x-molis-plugin-page": sheet.page_id })).status, 403, "the page in its frame");
  await h.build(SECOND);
  await h.install(await h.bundle());
  const kept = await earlier();
  assert.deepEqual([kept.status, kept.body.kept.clears, typeof kept.body.kept.previous], [200, true, "object"], JSON.stringify(kept.body));

  // One more is there in the old table that nobody copied: what it says is told to the person's shell, and to nobody else.
  writeRow(library(h.f.home, h.id));
  const target = (await h.row()).uninstall_target, body = { plugin_id: h.id, target }, rows = (headers?: Record<string, string>) => h.at<PluginEarlierRows>("/api/plugin-trust/installed/earlier/rows", body, headers);
  const told = await h.at<PluginEarlierKept>("/api/plugin-trust/installed/earlier", body);
  assert.deepEqual([told.body.clears, told.body.spaces.map(({ state, tables }) => [state, tables[0]!.left])], [false, [["left", 1]]]);
  assert.doesNotMatch(JSON.stringify([told.body, (await earlier()).body]), /Night boat/u, "by count and place");
  assert.partialDeepStrictEqual((await rows()).body, { tables: [{ table: "entries", left: 1, rows: [{ id: "late", title: "Night boat" }] }] });
  for (const headers of [{ "x-molis-plugin-page": "page" }, { "x-molis-context-page": sheet.page_id }] as Record<string, string>[]) {
    const refused = await rows(headers);
    assert.equal(refused.status >= 400, true, JSON.stringify(headers));
    assert.doesNotMatch(JSON.stringify(refused.body), /Night boat/u);
  }
  for (const audience of ["user", "agent", "workflow", "mcp", "plugin"] as const) {
    await assert.rejects(h.f.host.actionClient((await h.f.personal()).reference).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience, permissions: ["plugin-install:write", "plugin-install:read"], principal: audience === "user" ? { kind: "human", entry: "workbench" } : simulatedPrincipal(audience), project_id: PERSONAL_SPACE_PROJECT_ID },
      { capability_id: "plugins.installed.earlier.rows" }, body), (error: unknown) => error instanceof ActionError && !/Night boat/u.test(JSON.stringify([error.message, error])), `${audience} without the settings entry`);
  }

  // Their own press somewhere else in the workbench is not the one in the project's settings.
  await assert.rejects(h.f.host.actionClient((await h.f.personal()).reference).invoke(person(PERSONAL_SPACE_PROJECT_ID), { capability_id: "plugins.installed.earlier.rows" }, body), (error: unknown) => error instanceof ActionError && !/Night boat/u.test(JSON.stringify([error.message, error])), "without the settings entry");

  // The Studio's own page reads the count as they open it, with no press of theirs, and nothing of what the rows say.
  const left = await h.studio<{ earlier: PluginEarlierKept }>("earlier.get", { build_uuid: h.draft.build_uuid });
  assert.deepEqual(left.earlier.spaces.map(({ state }) => state), ["left"]);
  assert.doesNotMatch(JSON.stringify(left), /Night boat/u);
  // From there the person goes back, by the same sheet and the same press.
  const back = await sheet({ operation: "back", plugin_id: h.id, target: (await earlier()).body.target });
  assert.deepEqual([back.status, typeof back.body.goes_back, back.body.effects?.removed], [200, "object", []], JSON.stringify(back.body));
  assert.equal((await sheet({ operation: "confirm", preview_id: back.body.preview_id })).status, 200);
  assert.equal((await earlier()).body.kept.went_back, true);
});

test("S-studio-sandbox-contained what a version has no more is the person's alone to let go: until they have it is not done, it gives nothing, and keeps nobody from installing", slow, async t => {
  const had: Money = { actions: [declaredAction("money.pdf", { query: true, permissions: ["money:read"] })], more: `{ capability_id: "money.pdf", handle() { return {}; } },` };
  const h = await changing(t, had), { build_uuid } = h.draft, part = { kind: "action", id: "money.pdf" }, state = async () => (await h.studio<StudioQaState>("requirements.get", { build_uuid })).removed;
  await h.build({});
  assert.deepEqual((await state())?.map(({ id, state, gone }) => [id, state, gone]), [["money.pdf", "open", true]]);
  const built = await h.studio<StudioBuildResult>("build", { build_uuid }, true);
  assert.ok(built.warnings.some(({ code, text }) => code === "part_removed" && text.includes("money.pdf")), JSON.stringify(built.warnings));
  assert.equal(studioQaVerdict(await h.studio<StudioQaState>("requirements.get", { build_uuid })), "continue");

  // The team asks, in the draft's own round, and cannot answer for them.
  h.speaksFor(build_uuid);
  await h.studio("removals.ask", { build_uuid, parts: [part] }, true);
  await assert.rejects(h.studio("removals.ask", { build_uuid, parts: [{ kind: "action", id: "money.nothing" }] }, true), { code: "plugin_builder.control_invalid" }, "only what the installed version has");
  const before = JSON.stringify((await h.row()).permissions);
  for (const [who, change] of Object.entries(OTHERS)) for (const [name, input] of Object.entries({ "removals.decide": { parts: [part], agree: true }, "removals.get": {}, "earlier.get": {}, "update.told": {} })) {
    const refused = await h.f.host.homeActionClient().invoke({ ...person(null), user_action: undefined, permissions: [...PLUGIN_STUDIO_PERMISSIONS], ...change } as never, { provider_id: PLUGIN_STUDIO_PROVIDER_ID, capability_id: `plugin_builder.${name}` }, { build_uuid, ...input }).then(() => assert.fail(`${who} ${name}`), (error: unknown) => error);
    assert.ok(refused instanceof ActionError, `${who} ${name}`);
  }
  assert.deepEqual((await state())?.map(({ state }) => state), ["asked"]);
  const asked = await h.studio<StudioRemovalsAsked>("removals.get", { build_uuid });
  assert.deepEqual(asked.parts.map(({ id, state, used_at, times }) => [id, state, used_at, times === null || times.person >= 0]), [["money.pdf", "asked", [], true]]);

  // They want it back: the work is not done until it is there. They let it go: that is all it does.
  await h.studio("removals.decide", { build_uuid, parts: [part], agree: false });
  assert.deepEqual([(await state())?.[0]?.state, studioQaVerdict(await h.studio<StudioQaState>("requirements.get", { build_uuid }))], ["kept", "continue"]);
  // Nobody is kept from putting a version in that they want as it is.
  const sheet = await h.page(), shown = await sheet({ operation: "preview", bundle: await h.bundle() });
  assert.deepEqual([shown.status, shown.body.tried?.stops], [200, []], JSON.stringify(shown.body));
  await h.studio("removals.decide", { build_uuid, parts: [part], agree: true });
  assert.equal((await state())?.[0]?.state, "agreed");
  assert.equal(JSON.stringify((await h.row()).permissions), before, "and no permission came of it");
  assert.deepEqual(rowsIn(library(h.f.home, h.id)).find(([name]) => name === "entries")![1].map(one => ({ ...one as object })), SPENT.map(([id, title, amount, note]) => ({ id, title, amount, note })));
  const done = await sheet({ operation: "confirm", preview_id: shown.body.preview_id });
  assert.equal(done.status, 200, JSON.stringify(done.body));
});

test("114-4 a version that is in place and does not start is told to be just that, with the way back, which was not promised as nobody had tried it", slow, async t => {
  const h = await changing(t), sheet = await h.page(), stops = `if (db.get("SELECT 1 FROM entries")) throw new Error("Not with these");`;
  // Its own code may read files, which no copy has: that it did not start there says nothing for sure, so the person decides.
  await h.next({ declared: { local_access: { files: true, reason_text: { literal: "Reads receipts" } } }, start: stops });
  const bundle = await h.bundle(), shown = await sheet({ operation: "preview", bundle }), before = h.digest();
  assert.deepEqual([shown.status, shown.body.tried?.stops, shown.body.tried?.way_back], [200, [], false], JSON.stringify(shown.body.tried));
  const failed = await sheet<{ details?: { install_phase?: string } }>({ operation: "confirm", preview_id: shown.body.preview_id });
  assert.deepEqual([failed.status >= 400, failed.body.details?.install_phase, h.digest() === before], [true, "start", false], "it is the one that is there now");
  const again = (await sheet<{ already_installed: boolean; stopped?: true }>({ operation: "preview", bundle })).body, drafted = async () => (await h.studio<{ installed: { current: boolean; stopped?: true; back?: true } }>("drafts.get", { build_uuid: h.draft.build_uuid })).installed;
  assert.deepEqual([again.already_installed, again.stopped, (await drafted()).current, (await drafted()).stopped], [true, true, true, true]);
  const kept = (await sheet<{ target: object; kept: PluginEarlierKept }>({ operation: "earlier", plugin_id: h.id })).body;
  assert.ok(kept.kept.previous && !kept.kept.went_back);
  const back = await sheet({ operation: "back", plugin_id: h.id, target: kept.target });
  assert.equal((await sheet({ operation: "confirm", preview_id: back.body.preview_id })).status, 200);
  assert.deepEqual([h.digest(), (await drafted()).stopped, ((await h.installed(h.id, "money.list")) as { items: object[] }).items.length], [before, undefined, 2]);
  // The latest build is the one they left. Once the team has made another, that is no version to put in again.
  assert.equal((await drafted()).back, true);
  await h.build({ size: 4 });
  assert.equal((await drafted()).back, undefined);
  // Switched off it does not run either, and nothing is wrong with it.
  assert.equal((await h.at("/api/plugin-trust/installed/disable", { plugin_id: h.id })).status, 200);
  assert.equal((await drafted()).stopped, undefined);
});

test("S-studio-sandbox-contained S-plugin-earlier-version a team project they were taken out of is not copied, tried or named, and keeps the old tables until its rows are copied", slow, async t => {
  const member = teamHome(t), h = await changing(t, {}, member.home), trip = await h.f.project("River night", [h.id]);
  await h.installed(h.id, "money.add", { id: "p1", title: "Night boat", amount: 9 }, trip);
  await h.f.host.closeProject(trip.reference);
  const were = member.access;
  member.takenOut(trip.project_id);
  const tried = await h.next(SECOND);
  assert.deepEqual([tried.ok, tried.spaces.length], [true, 1]);
  const told = JSON.stringify([tried, await h.studio("update.told", { build_uuid: h.draft.build_uuid }), (await (await h.page())({ operation: "preview", bundle: await h.bundle() })).body]);
  assert.doesNotMatch(told, /River|Night boat/u);
  await h.install(await h.bundle());
  const body = { plugin_id: h.id, target: (await h.row()).uninstall_target }, earlier = async () => (await h.at<PluginEarlierKept>("/api/plugin-trust/installed/earlier", body)).body;
  const kept = await earlier();
  assert.deepEqual([kept.unopened, kept.clears, kept.held, kept.spaces.map(({ project_id }) => project_id)], [1, false, [{ reason: "not_open" }], [PERSONAL_SPACE_PROJECT_ID]], JSON.stringify(kept));
  assert.doesNotMatch(JSON.stringify(kept), new RegExp(`River|${trip.project_id}`, "u"));
  const { previous } = await h.row();
  assert.partialDeepStrictEqual((await h.at<PluginEarlierKept>("/api/plugin-trust/installed/earlier/clear", { ...body, ...previous })).body, { clears: false, held: [{ reason: "not_open" }] }, "asked for all the same, nothing is cleared");
  assert.equal(rowsIn(library(h.f.home, h.id, trip.project_id)).find(([name]) => name === "entries")![1].length, 1);
  // Theirs again, it opens and copies what it has like any other.
  member.access = were;
  const { spaces } = await earlier();
  assert.deepEqual(spaces.find(({ project_id }) => project_id === trip.project_id)?.state, "waiting");
});

/** An entry the version that is there knows nothing of, as a crash of an older one may leave it. */
function writeRow(file: string): void {
  const db = openSqliteConnection(file);
  try { db.exec("INSERT INTO entries (id, title, amount) VALUES ('late', 'Night boat', 24)"); } finally { db.close(); }
}
