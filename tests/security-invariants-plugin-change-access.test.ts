import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { type ActionCallContext, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginEarlierKept, PluginInUseBy } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { forgetStudioInstalls } from "@molis-ai/molis-work-plugin-studio";
import { servicePermission } from "@molis-ai/molis-work-app-local-host/testing";
import { declaredAndHeld } from "@molis-ai/molis-work-service-permissions";
import { pluginCallUnderWay } from "../apps/local-host/dist/extension-host/extension-host.js";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { changing, SECOND, type Sheet, SHORT } from "./fixtures/studio-change.js";
import { library, rowsIn } from "./fixtures/studio-money.js";
import { declaredAction } from "./fixtures/studio-manifest.js";
import { until } from "./fixtures/studio-world.js";
import { teamHome } from "./fixtures/team-home.js";

// Changing a plugin the person uses, where what they may open or have agreed to is another from one space to the next, and from one moment to the next.
const slow = { timeout: 300_000 };

test("S-studio-sandbox-contained a project they were taken out of after the version was tried there is told of no more, and the version is tried again without it", slow, async t => {
  const member = teamHome(t), h = await changing(t, {}, member.home), trip = await h.f.project("River night", [h.id]), sheet = await h.page();
  await h.installed(h.id, "money.add", { id: "p1", title: "Night boat", amount: 9 }, trip);
  await h.f.host.closeProject(trip.reference);
  await h.build({ ...SECOND, shown: "id, title, amount * 2 AS amount, note" });
  const told = async () => JSON.stringify([await h.studio("update.told", { build_uuid: h.draft.build_uuid }), (await sheet({ operation: "preview", bundle: await h.bundle() })).body]);
  const before = await told();
  assert.match(before, /River night/u);
  assert.match(before, /Night boat/u);
  member.takenOut(trip.project_id);
  assert.doesNotMatch(await told(), /River|Night boat/u);
  const team = JSON.stringify(await h.studio("sandbox.test", { build_uuid: h.draft.build_uuid }, true));
  assert.match(team, /"place":1/u);
  assert.doesNotMatch(team, /"place":2/u);
});

test("S-closed-permissions a version that reads more of what is the person's own is agreed to space by space, and the use of their AI once for all of them, as its sheet says", slow, async t => {
  const h = await changing(t), other = await h.f.project("Other", [h.id]), theirs = ["materials:original", "sessions:history", "workspace:read"], uses = [...theirs, "model:invoke"], service = h.f.host.permissions!.service;
  await h.build({ permissions: uses });
  const shown = await (await h.page())({ operation: "preview", bundle: await h.bundle() });
  assert.deepEqual([shown.status, shown.body.effects?.more.ai], [200, true], JSON.stringify(shown.body));
  await h.install(await h.bundle());
  const held = (project: string) => uses.filter(permission => servicePermission(() => service, project)({ plugin_id: h.id, grants: uses }, permission)), named = async () => [(await h.row()).unagreed_permissions, (await h.row(`/projects/${other.project_id}`)).unagreed_permissions?.toSorted()];
  // The plugin runs in the other space too, and is asked for there.
  await h.installed(h.id, "money.list", {}, other);
  assert.deepEqual([await named(), held(PERSONAL_SPACE_PROJECT_ID), held(other.project_id)], [[undefined, theirs], uses, ["model:invoke"]]);
  for (const project of [PERSONAL_SPACE_PROJECT_ID, other.project_id]) assert.deepEqual(theirs.filter(permission => declaredAndHeld(service, h.id, project, [permission])), project === other.project_id ? [] : theirs);
  // The next one asks for nothing more, and says nothing of it.
  await h.build({ permissions: uses, size: 3 });
  const next = (await (await h.page())({ operation: "preview", bundle: await h.bundle() })).body;
  assert.equal(next.effects!.more.ai, undefined);
});

test("S-closed-permissions S-plugin-earlier-version going back, or on, says what nobody in this space has agreed to, though the version that is there asks for it too", slow, async t => {
  const h = await changing(t), other = await h.f.project("Other", [h.id, h.maker]), base = `/projects/${other.project_id}`, asks = { permissions: ["vcs:run"], declared: { local_access: { network: true, reason_text: { literal: "Looks up that day's rate" } } } };
  for (const size of [2, 3]) { await h.build({ ...asks, size }); await h.install(await h.bundle()); }
  assert.deepEqual([(await h.row(base)).unagreed_permissions?.toSorted(), (await h.row()).unagreed_permissions], [["local:network", "vcs:run"], undefined]);
  const back = { operation: "back", plugin_id: h.id, target: (await h.row()).uninstall_target }, fresh = ({ permissions, effects }: Sheet) => [permissions.filter(one => one.fresh).map(({ permission }) => permission), effects!.more.network];
  const there = await (await h.page(h.maker, base))(back), here = await (await h.page(h.maker))(back);
  assert.deepEqual([there.status, fresh(there.body)], [200, [["vcs:run"], true]], JSON.stringify(there.body));
  assert.deepEqual([here.status, fresh(here.body)], [200, [[], undefined]]);
  // In a space it is added to, the sheet over a page lists the same, and not that there is nothing to confirm.
  const third = await h.f.project("Third", [h.maker]), added = await (await h.page(h.maker, `/projects/${third.project_id}`))<{ installed_elsewhere?: true; asks_here?: string[] }>({ operation: "preview", bundle: await h.bundle() });
  assert.deepEqual([added.status, added.body.installed_elsewhere, added.body.asks_here?.toSorted()], [200, true, ["local:network", "vcs:run"]]);
});

test("S-package-install-sheet what the sheet says of the person's other spaces stays out of the work records", slow, async t => {
  const h = await changing(t, { actions: [declaredAction("money.pdf", { query: true, permissions: ["money:read"] })], more: `{ capability_id: "money.pdf", handle() { return {}; } },` });
  const trip = await h.f.project("River night", [h.id]);
  await h.installed(h.id, "money.add", { id: "p1", title: "Boat", amount: 9 }, trip);
  await h.f.host.closeProject(trip.reference);
  await h.build({ ...SECOND });
  const shown = await (await h.page())({ operation: "preview", bundle: await h.bundle() });
  assert.match(JSON.stringify(shown.body.effects), /River night/u);
  await h.install(await h.bundle());
  const { previous, uninstall_target: target } = await h.row(), cleared = await h.at("/api/plugin-trust/installed/earlier/clear", { plugin_id: h.id, target, ...previous });
  assert.match(JSON.stringify(cleared.body), /River night/u, "it is told why nothing is cleared yet");
  const client = h.f.host.actionClient((await h.f.personal()).reference), agent = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "agent", principal: simulatedPrincipal("agent"), permissions: [], project_id: PERSONAL_SPACE_PROJECT_ID } as unknown as ActionCallContext;
  const { records } = await client.invoke(agent, { capability_id: "observation.records.query", provider_id: "system.observation" }, { newest_first: true, limit: 200 }) as { records: { record_id: string }[] };
  const of = (name: string) => records.filter(one => JSON.stringify(one).includes(name)), ours = [...of("plugins.install.preview"), ...of("plugins.installed.earlier.clear")];
  assert.ok(of("plugins.install.preview").length && of("plugins.installed.earlier.clear").length, "that it was asked is kept");
  for (const { record_id } of ours) for (const role of ["input", "result"]) {
    const evidence = await client.invoke(agent, { capability_id: "observation.evidence.get", provider_id: "system.observation" }, { record_id, role }).catch((error: unknown) => error);
    assert.doesNotMatch(JSON.stringify([evidence, String(evidence)]), /River/u);
  }
});

test("S-package-install-sheet C-09 a space taken away while the version waits ends the press, also where it is given back before what is waited for is over", slow, async t => {
  const hold = { actions: [declaredAction("money.hold", { permissions: ["money:write"], scheduling: "concurrent" })], more: `{ capability_id: "money.hold", async handle(_caller: any, { ms }: any) { await new Promise(done => setTimeout(done, ms)); return {}; } },` };
  const member = teamHome(t), h = await changing(t, hold, member.home), trip = await h.f.project("River night", [h.id, h.maker]), base = `/projects/${trip.project_id}`, stands = h.digest(), sheet = await h.page(h.maker, base);
  type Waits = { in_use?: readonly PluginInUseBy[] };
  await h.build({ ...SECOND, ...hold });
  const ways = {
    page: (step: string, body: object) => sheet<Sheet & Waits>({ operation: step, ...body }),
    settings: (step: string, body: object) => h.at<Sheet & Waits>(`/api/plugin-trust/install/${step}`, step === "confirm" ? { ...body, consent: true, unless_in_use: true } : body, undefined, base),
  };
  for (const [way, ask] of Object.entries(ways)) {
    const { preview_id } = (await ask("preview", { bundle: await h.bundle() })).body, long = h.installed(h.id, "money.hold", { ms: 4_000 }).then(() => "done", () => "ended");
    await until(async () => !!await pluginCallUnderWay(h.f.home, h.id));
    assert.ok((await ask("confirm", { preview_id })).body.in_use?.length, way);
    const waiting = ask("wait", { preview_id }), were = member.access;
    await new Promise(done => setTimeout(done, 300));
    member.takenOut(trip.project_id);
    member.access = were;
    assert.equal((await waiting).status >= 400, true, way);
    assert.equal(await long, "done");
    assert.equal((await ask("confirm", { preview_id })).status >= 400, true, `${way}: afterwards`);
    assert.equal(h.digest(), stands, way);
  }
});

test("S-package-install-sheet S-plugin-earlier-version over data that was kept a draft is tried like any other, and rows that stayed behind are said where nothing was replaced", slow, async t => {
  const h = await changing(t), sheet = await h.page(), rows = () => Object.fromEntries(rowsIn(library(h.f.home, h.id)).filter(([name]) => name.startsWith("entries")).map(([name, all]) => [name, all.length]));
  assert.equal((await h.at("/api/plugin-trust/installed/uninstall", { plugin_id: h.id, keep_data: true, target: (await h.row()).uninstall_target })).status, 200);
  await h.build(SHORT);
  const shown = await sheet({ operation: "preview", bundle: await h.bundle() });
  assert.deepEqual([shown.status, shown.body.tried?.stops.length, shown.body.tried?.spaces.map(({ before, after }) => [before, after])], [200, 1, [[5, 4]]], JSON.stringify(shown.body));
  assert.equal((await sheet({ operation: "confirm", preview_id: shown.body.preview_id })).status >= 400, true);
  // The package itself is anybody's from a file, and then only what came of it can be said.
  await h.install(await h.bundle());
  assert.deepEqual(rows(), { entries: 5, entries_2: 4 });
  const row = await h.row(), opened = await h.at<{ version_notice?: true }>("/api/host/plugin-pages", { plugin_id: h.id });
  assert.deepEqual([row.previous, opened.body.version_notice], [undefined, true]);
  const kept = await h.at<PluginEarlierKept>("/api/plugin-trust/installed/earlier", { plugin_id: h.id, target: row.uninstall_target });
  assert.deepEqual(kept.body.spaces.map(({ state }) => state), ["left"]);

  // Where the package that wrote what was kept is gone there is nothing to hold another against, and that keeps nobody from their data.
  assert.equal((await h.at("/api/plugin-trust/installed/uninstall", { plugin_id: h.id, keep_data: true, target: row.uninstall_target })).status, 200);
  rmSync(join(h.f.home, "plugin-packages", h.id), { recursive: true });
  await h.build({ ...SECOND, size: 3 });
  const again = await sheet({ operation: "preview", bundle: await h.bundle() });
  assert.deepEqual([again.status, again.body.tried], [200, undefined], JSON.stringify(again.body));
  assert.equal((await sheet({ operation: "confirm", preview_id: again.body.preview_id })).status, 200);
  // Once all of it came along nothing is brought up as the page opens.
  assert.deepEqual([rows(), (await h.at<{ version_notice?: true }>("/api/host/plugin-pages", { plugin_id: h.id })).body.version_notice], [{ entries: 5, entries_2: 5 }, undefined]);
});

test("where the assistant is using it, the sheet has the way to that conversation, and only to one of this space", slow, async t => {
  const hold = { actions: [declaredAction("money.hold", { permissions: ["money:write"], scheduling: "concurrent" })], more: `{ capability_id: "money.hold", async handle(_caller: any, { ms }: any) { await new Promise(done => setTimeout(done, ms)); return {}; } },` };
  const h = await changing(t, hold), personal = await h.f.personal(), store = h.f.host.assistantStore!();
  const { work_id } = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "What I spent", scope: PERSONAL_SPACE_PROJECT_ID, origin: null, project_ref: personal.reference });
  store.update(LOCAL_PERSON_ACTOR_ID, work_id, null, { session_id: "the-session" }, false);
  await h.build({ ...SECOND, ...hold });
  const sheet = await h.page(), { preview_id } = (await sheet({ operation: "preview", bundle: await h.bundle() })).body;
  const call = h.f.host.actionClient(personal.reference).invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "agent", principal: simulatedPrincipal("agent"), runtime_session_id: "the-session", permissions: ["money:write"], project_id: PERSONAL_SPACE_PROJECT_ID } as unknown as ActionCallContext,
    { capability_id: "money.hold", provider_id: h.id }, { ms: 3_000 }).catch((error: unknown) => error);
  await until(async () => !!await pluginCallUnderWay(h.f.home, h.id));
  const waits = await sheet<{ in_use?: readonly PluginInUseBy[] }>({ operation: "confirm", preview_id });
  assert.deepEqual(waits.body.in_use, [{ by: "assistant", project_id: PERSONAL_SPACE_PROJECT_ID, session_id: "the-session", work_id }], JSON.stringify(waits.body));
  await call;
});

test("a plugin of the kind they make that was not made on this computer says where it is changed, until the draft is here", slow, async t => {
  // What the Studio makes names no publisher.
  const h = await changing(t, { declared: { publisher: undefined } }), says = async () => { const { made_here, made_elsewhere } = await h.row(); return [made_here !== undefined, made_elsewhere]; };
  assert.deepEqual(await says(), [true, undefined]);
  await h.studio("drafts.delete", { build_uuid: h.draft.build_uuid });
  assert.deepEqual(await says(), [true, undefined], "it was made here, and is written anew from what is installed");
  // As on a computer that only has the package.
  forgetStudioInstalls(h.f.home, h.id);
  assert.deepEqual(await says(), [false, true]);
});
