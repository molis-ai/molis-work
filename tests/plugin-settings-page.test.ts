import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { homeLayoutActions } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { PluginInstallService, PluginPackageStore } from "@molis-ai/molis-work-app-local-host/testing";
import { ProjectRecycle } from "@molis-ai/molis-work-module-projects";
import { MemoryPluginConsentLedger } from "@molis-ai/molis-work-plugin-runtime/testing";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { installedRepairStage } from "../apps/local-host/dist/installed-release.js";
import { replaceLines, replaceLinesHtml } from "../apps/workbench/dist/replace-details.js";
import { answeredBy, pluginSettings, type SettingsAnswers } from "./fixtures/plugin-settings-page.js";
import { changing, SECOND, type Sheet } from "./fixtures/studio-change.js";
import { declaredAction } from "./fixtures/studio-manifest.js";
import { library } from "./fixtures/studio-money.js";
import { teamHome } from "./fixtures/team-home.js";

// Batch 114-4: what the settings of a space say of a plugin before it is turned off or taken off. The page is the one that is shipped, and every press is
// made on it; where a Host answers, it gets the page's own requests and nothing the test adds to them.

const slow = { timeout: 300_000 };
const P = "workbench.plugin-update.", S = "workbench.settings-plugins.", D = "workbench.plugin-data.";

test("taking a plugin off with its data says first, where it was pressed, in which spaces something goes and how much, and both presses say how many spaces it is taken off in", slow, async t => {
  const member = teamHome(t), h = await changing(t, {}, member.home);
  const kept = async (name: string, rows: number) => {
    const space = await h.f.project(name, [h.id]);
    for (let row = 0; row < rows; row += 1) await h.installed(h.id, "money.add", { id: `${name} ${row}`, title: `${name} ${row}`, amount: 1 }, space);
    return space;
  };
  const river = await kept("River night", 2), old = await kept("Old plans", 1), secret = await kept("Secret lake", 3);
  await h.f.host.closeProject(old.reference);
  const catalog = openSqliteConnection(join(h.f.home, "projects", "catalog.db"));
  try { new ProjectRecycle(catalog, () => new Date().toISOString(), join(h.f.home, "projects")).stageHidden(old.project_id); } finally { catalog.close(); }
  member.takenOut(secret.project_id);
  const files = () => [PERSONAL_SPACE_PROJECT_ID, river.project_id, old.project_id, secret.project_id].filter(space => existsSync(library(h.f.home, h.id, space))).length;
  const asked: string[] = [], page = await pluginSettings(river.project_id, h.id, answeredBy(h.f, path => asked.push(path.split("/api/")[1]!)), "zh");
  await page.until("how many", () => page.button(page.word(S + "uninstall-keep-data-places", { count: 2 })));
  const drop = page.button(page.word(S + "uninstall-delete-data-places", { count: 2 }))!;
  page.press(drop);
  const open = () => page.until("what goes", () => page.row()!.querySelector("[data-delete-ask]")?.querySelector("[data-replace-part]") && page.row()!.querySelector("[data-delete-ask]")), ask = await open();
  const lines = () => ask.querySelectorAll("[data-replace-part]").map(line => [line.querySelector(".replace-line__text")!.textContent, line.querySelector("small")?.textContent]);
  const count = (rows: number) => page.word(D + "place-count", { count: rows });
  assert.deepEqual(new Map(lines() as [string, string | undefined][]), new Map([["我的工作台", count(5)], ["Old plans", `${count(1)} · ${page.word(D + "place-recycled")}`], ["River night", count(2)], [page.word(S + "uninstall-unopened", { count: 1 }), undefined]]));
  assert.doesNotMatch(page.root.textContent, /Secret lake/u);
  assert.ok(ask.querySelector("[data-begin]"), "it can be taken out first, in the same place");
  assert.equal(ask.querySelector("strong")!.focused, true);

  const cancel = () => ask.querySelectorAll("button").find(button => button.textContent === page.word("common.control.cancel"))!;
  page.press(cancel());
  assert.deepEqual([page.row()!.querySelector("[data-delete-ask]"), drop.focused, drop.isConnected, page.row()!.querySelectorAll("[data-data-out]").length], [null, true, true, 1]);
  page.press(drop);
  const again = await open();
  assert.deepEqual([files(), asked.includes("plugin-trust/installed/uninstall")], [4, false], "until it is pressed there nothing goes");
  page.press(again.querySelector("[data-delete-now]")!);
  await page.until("gone from the list", () => page.toasts.length && !page.row());
  assert.equal(files(), 0);
  assert.equal(new PluginPackageStore(h.f.home).record(h.id)!.state, "uninstalled");
});

test("what is said before a plugin is turned off is of this space, with the reminders it has set here, and what only taking it off changes is said of the others", slow, async t => {
  const remind = { actions: [declaredAction("money.remind", { permissions: ["money:write"] })], more: `{ capability_id: "money.remind", handle() { services.due.register({ entry_key: "pay", due_at: new Date(Date.now() + 86_400_000).toISOString() }); return {}; } },` };
  const h = await changing(t, remind), trip = await h.f.project("River night", [h.id]), personal = await h.f.personal();
  for (const [space, name] of [[personal, "This month"], [trip, "On the way"]] as const) {
    await h.f.host.actionClient(space.reference).invoke(await h.f.host.localPersonContext(space.reference), homeLayoutActions.save, { layout: { blocks: [{ id: "due", kind: "plugin", plugin_id: h.id, name }] } });
  }
  await h.installed(h.id, "money.remind");
  const shown = async (space: string) => {
    const page = await pluginSettings(space, h.id, answeredBy(h.f), "zh"), uses = await page.until("who uses it", () => { const box = page.row()?.querySelector("[data-plugin-uses]"); return box && !box.hidden ? box : null; });
    const parts = () => uses.children.flatMap(part => part.tagName === "UL" ? part.children.map(line => `${line.dataset.replacePart}: ${line.textContent}`) : [part.textContent]);
    return { page, parts: parts() };
  };
  const block = (word: (key: string, values?: Record<string, string>) => string, name: string, ...more: string[]) => `place: ${[word("workbench.action-usages.home.block", { block: name }) + word("workbench.action-usages.home.gone"), ...more].join(" · ")}`;
  const here = await shown(PERSONAL_SPACE_PROJECT_ID), { word } = here.page;
  assert.deepEqual(here.parts, [word(P + "uses-here"), block(word, "This month"), `timed: ${word(P + "uses-timed")}`, word(P + "uses-off"), word(P + "uses-elsewhere"), block(word, "On the way", "River night")]);
  const there = await shown(trip.project_id);
  assert.deepEqual(there.parts.slice(0, 4), [word(P + "uses-here"), block(word, "On the way"), word(P + "uses-off"), word(P + "uses-elsewhere")], "no reminder of it is set there");
  assert.ok(there.parts.slice(4).includes(`timed: ${word(P + "uses-elsewhere-timed", { places: word("workbench.chooser.personal-space") })}`), "taken off, it loses the one it set elsewhere: " + JSON.stringify(there.parts));

  here.page.press(here.page.button(word(S + "deactivate"))!);
  await here.page.until("switched off", () => here.page.button(word(S + "enable")));
  const off = await shown(PERSONAL_SPACE_PROJECT_ID), still = await h.row(`/projects/${trip.project_id}`);
  assert.deepEqual([off.parts.some(part => part.startsWith("timed")), off.parts.includes(word(P + "uses-off")), still.state], [false, false, "running"]);
});

const MONEY = "7e0a4b1c-52c1-4b0e-9a40-0f1f2f9c3d57", target = { install_id: MONEY, installation_generation: "one", manifest_digest: "a".repeat(64) };
const money = (more: Partial<ProjectPluginInstalledView> = {}) => ({ plugin_id: MONEY, install_id: MONEY, name: "Money", state: "running", manifest_available: true, has_views: true, uninstall_target: target, permissions: [{ permission: "storage:private", reason: "" }], jobs: [], consents: [], pending_defaults: [], recovery_error: null, ...more });
/** A Host of which only what is listed is asked. */
const answers = (given: Record<string, (body: never) => unknown>, stream?: SettingsAnswers["stream"]): SettingsAnswers => ({
  answer: async (path, { body }) => {
    const name = Object.keys(given).find(one => path.endsWith(one));
    return name ? given[name]!(body as never) : path.endsWith("/installed/usages") ? { everywhere: { usages: [], issues: [] }, spaces: [], not_open: [] } : path.endsWith("/installed/earlier") ? { spaces: [], held: [], clears: false } : { plugins: [], refused: [] };
  },
  ...(stream ? { stream } : {}),
});

test("a plugin is not taken off while what it keeps is still being taken out, and the line that says where the file went can be put away", async () => {
  const exported = Promise.withResolvers<unknown>(), taken: unknown[] = [];
  const page = await pluginSettings("p", MONEY, answers({
    "/overview": () => ({ plugins: taken.length ? [] : [money()] }), "/data/places": () => ({ plugin_id: MONEY, places: [{ project_id: "p", name: "River night", rows: 2, files: 1, bytes: 9, earlier: 4 }] }),
    "/installed/uninstall": body => { taken.push(body); return { plugin_id: MONEY, state: "uninstalled" }; },
  }, async () => exported.promise));
  page.press(await page.until("the press", () => page.button(page.word(S + "uninstall-delete-data"))));
  const ask = await page.until("what goes", () => page.row()!.querySelector("[data-delete-ask]")?.querySelector("[data-replace-part]")?.closest("[data-delete-ask]"));
  assert.equal(ask.querySelector("small")!.textContent, [page.word(D + "place-count", { count: 2 }), page.word(D + "place-files", { count: 1 }), page.word(D + "place-earlier", { count: 4 })].join(" · "));
  page.press(ask.querySelector("[data-begin]")!);
  const choose = await page.until("which", () => ask.querySelectorAll(".data-out button").find(button => button.textContent === page.word(D + "start")));
  page.press(choose);
  await page.until("under way", () => ask.querySelector(".data-out__busy"));
  const now = ask.querySelector("[data-delete-now]")!;
  page.press(now);
  assert.deepEqual([taken, ask.textContent.includes(page.word(S + "uninstall-after-export")), now.disabled], [[], true, false]);
  exported.resolve({ filename: "Money.zip", size_bytes: 9, places: 1, rows: 2, files: 1, unread: [], left_out: 0, shelf_item_id: "item" });
  const away = await page.until("where it went", () => ask.querySelectorAll(".data-out button").find(button => button.textContent === page.word("workbench.assistant-notice.dismiss")));
  page.press(away);
  assert.deepEqual([ask.querySelector(".data-out a"), ask.querySelector("[data-begin]")!.focused], [null, true]);
  page.press(now);
  await page.until("taken off", () => page.toasts.length && !page.row());
  assert.deepEqual(taken, [{ plugin_id: MONEY, keep_data: false, target }]);
});

test("where it cannot be read what a plugin keeps, that is said, and it can still be taken off", async () => {
  const taken: unknown[] = [], page = await pluginSettings("p", MONEY, answers({
    "/overview": () => ({ plugins: taken.length ? [] : [money()] }), "/data/places": () => { throw new Error("Nobody can say"); }, "/installed/uninstall": body => { taken.push(body); return { plugin_id: MONEY, state: "uninstalled" }; },
  }));
  page.press(await page.until("the press", () => page.button(page.word(S + "uninstall-delete-data"))));
  const now = page.row()!.querySelector("[data-delete-now]")!;
  assert.equal(now.disabled, true, "not before it was looked");
  await page.until("that it failed", () => page.row()!.textContent.includes("Nobody can say"));
  page.press(now);
  await page.until("taken off", () => !page.row());
  assert.equal(taken.length, 1);
});

test("a plugin whose package cannot be read gives the same reason in the settings as on its own page: one that is part of the application is never said to be put back here", async () => {
  const at = "2027-01-02T09:00:00.000Z", record = (more: object) => ({ install_id: MONEY, installation_generation: "one", plugin_id: MONEY, deployment: "local", host_id: "host", execution: "sandbox", package_digest: "b".repeat(64), manifest_digest: "a".repeat(64), selected_entrypoint: "./index.mjs", state: "crashed", grants: [], recovery_count: 0, last_error_code: null, installed_at: at, updated_at: at, uninstalled_at: null, retain_private_data: true, ...more }) as unknown as PluginInstanceRecord;
  const kept = { plugin_uuid: MONEY, name: "Money", ui: { views: [{ view_id: "main", slot: "stage", title: "Money" }] } } as unknown as PluginManifest;
  for (const code of ["plugin.package_invalid", "plugin.package_missing"]) for (const [which, more, back, presses] of [["of the application", { package_source: "release" }, undefined, 0], ["their own", {}, { name: "Money", in_studio: true }, 1], ["from a file", {}, undefined, 0]] as const) {
    const service = new PluginInstallService({ ledger: new MemoryPluginConsentLedger(), installed: async () => [{ record: record(more), manifest: undefined, recoveryCode: code }], putsBack: async () => back } as never);
    const page = await pluginSettings("p", MONEY, answers({ "/overview": async () => ({ plugins: await service.installed("p", "en") }) }));
    const row = await page.until("its row", () => page.row()), reason = runWithLocale("en", () => installedRepairStage({ record: record(more), ...(back ? { kept } : {}) }, "project", "")!.unavailable.reason);
    assert.equal(row.querySelector(".settings-form-error")!.textContent, page.word(S + "could-not-start-error", { error: reason }), `${which} ${code}`);
    assert.equal(row.querySelectorAll("[data-put-back]").length, presses, which);
  }
});

test("once the version before is back in place or cleared, the keyboard goes on at the plugin's own row", async () => {
  let repaired = false;
  const page = await pluginSettings("p", MONEY, answers({ "/overview": () => ({ plugins: [money(repaired ? {} : { manifest_available: false, state: "crashed", recovery_error: "plugin.package_missing", puts_back: { name: "Money" } })] }), "/installed/repair": () => { repaired = true; return { plugin_id: MONEY }; } }));
  page.press(await page.until("the press", () => page.row()?.querySelector("[data-put-back]")));
  await page.until("its row", () => page.toasts.length && page.row()?.querySelector("summary")?.focused);
});

test("the sheet says of each place what its owner says becomes of it, and not that a card of the home page stops", slow, async t => {
  const pdf = { actions: [declaredAction("money.pdf", { query: true, permissions: ["money:read"] })], more: `{ capability_id: "money.pdf", handle() { return {}; } },` };
  const h = await changing(t, pdf), personal = await h.f.personal();
  await h.f.host.actionClient(personal.reference).invoke(await h.f.host.localPersonContext(personal.reference), homeLayoutActions.save, { layout: { blocks: [{ id: "kept", kind: "piece", piece_id: "card-1" }] },
    pieces: [{ piece_id: "card-1", content: { kind: "card", items: [{ kind: "action", title: "Save as PDF", summary: "", reference: { capability_id: "money.pdf", provider_id: h.id }, input: {} }] } }] } as never);
  await h.build(SECOND);
  const { body } = await (await h.page())<Sheet>({ operation: "preview", bundle: await h.bundle() }), { affected } = body.effects!;
  assert.deepEqual(affected.map(({ how, when_gone }) => [how, when_gone]), [["gone", "会用不了"]]);
  const lines = runWithLocale("zh", () => replaceLinesHtml(replaceLines({ name: "Money", effects: body.effects! })));
  assert.match(lines, /data-replace-part="affected"[^>]*>.*<small>会用不了/u);
  assert.doesNotMatch(lines, /停下/u);
});
