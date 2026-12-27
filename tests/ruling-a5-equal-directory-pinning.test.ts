import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import {
  pagePluginDirectory, defaultNavigationPinSeed, pinNavigationPlugin, readNavigationPins, readStoredNavigationPins, reorderNavigationPins,
  seedNavigationPinsIfAbsent, unpinNavigationPlugin, writeNavigationPins,
} from "@molis-ai/molis-work-app-local-host/testing";
import { renderPluginRail, sanitizePluginDirectory } from "@molis-ai/molis-work-app-workbench";
import { extendPluginIds, hostSurfaceDirectory, islandEntries, pluginMarketCards, railEntries, renderPickerExtend } from "@molis-ai/molis-work-app-workbench/testing";
import {
  directoryRegistry, placedDirectoryViews, stageOnlyDirectoryViews, type PluginDirectory, type PluginDirectoryEntry,
} from "@molis-ai/molis-work-ui-host";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

installHostUiText();

const primitives = {
  readText: (value: string) => value,
  escapeHtml: (value: unknown) => String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;"),
  icon: (name: string) => `<svg data-icon="${name}"></svg>`,
};

const zoneOf = (html: string, zone: string): string[] =>
  [...html.matchAll(new RegExp(`<button data-rail-zone="${zone}"[^>]*data-work-surface-open="([^"]+)"`, "g"))]
    .map(match => match[1]!)
    .filter(id => id !== "home");

const zoneTilesOf = (html: string, zone: string): string[] =>
  [...html.matchAll(new RegExp(`<div class="plugin-rail-tile[^"]*" data-plugin-tile="([^"]+)"[^>]*><button[^>]*data-rail-zone="${zone}"`, "g"))]
    .map(match => match[1]!);

function tileHtml(html: string, id: string): string {
  const at = html.indexOf(`data-plugin-tile="${id}"`);
  assert.ok(at >= 0, `expected tile for ${id}`);
  const start = html.lastIndexOf('<div class="plugin-rail-tile', at);
  const end = html.indexOf("</span></div>", start) + "</span></div>".length;
  return html.slice(start, end);
}

test("Ruling A5: PluginDirectoryEntry and RailEntry carry zero `chosen` runtime privilege across all producers", () => {
  const builtinDir = pagePluginDirectory();
  const marketDir = pagePluginDirectory();
  const hostDir = hostSurfaceDirectory();
  for (const dir of [builtinDir, marketDir, hostDir, sanitizePluginDirectory(builtinDir)]) {
    assert.ok(dir.length > 0);
    for (const entry of dir) {
      assert.equal("chosen" in entry, false, `directory entry ${entry.plugin_id} must not carry chosen`);
    }
  }
  const allIds = builtinDir.map(entry => entry.plugin_id);
  for (const list of [railEntries(allIds, builtinDir), islandEntries(allIds, builtinDir), railEntries(hostDir.map(entry => entry.plugin_id), hostDir)]) {
    for (const entry of list) {
      assert.equal("chosen" in entry, false, `rail entry ${entry.id} must not carry chosen`);
    }
  }
});

test("Ruling A5: directory-placement places stage-only built-in and external plugins identically", () => {
  const stageA = testPluginUuid("ruling-a5.stage-a");
  const stageB = testPluginUuid("ruling-a5.stage-b");
  const navAndStage = testPluginUuid("ruling-a5.nav-and-stage");
  const directory: PluginDirectory = [
    {
      plugin_id: stageA, name: "Stage A",
      ui: {
        views: [
          { view_id: "secondary", slot: "stage", title: "Stage A Second", order: 30 },
          { view_id: "primary", slot: "stage", title: "Stage A First", icon: "file", order: 10 },
        ],
      },
    },
    {
      plugin_id: stageB, name: "Stage B",
      ui: { views: [{ view_id: "main", slot: "stage", title: "Stage B", icon: "book", order: 20 }] },
    },
    {
      plugin_id: navAndStage, name: "Nav And Stage",
      ui: {
        views: [
          { view_id: "nav", slot: "navigator", title: "Nav And Stage", order: 5 },
          { view_id: "stage", slot: "stage", title: "Nav Stage", order: 5 },
        ],
      },
    },
  ];
  const enabled = [stageA, stageB, navAndStage];
  const registry = directoryRegistry(directory, enabled);
  assert.deepEqual(placedDirectoryViews(registry, "navigator").map(item => item.id), [navAndStage]);
  // Every stage-only plugin appears once, ordered by its earliest declared stage view, with no `chosen` filter.
  assert.deepEqual(
    stageOnlyDirectoryViews(registry).map(item => [item.id, item.view.view_id]),
    [[stageA, "primary"], [stageB, "main"]],
  );
  assert.deepEqual(
    railEntries(enabled, directory).filter(entry => !entry.platform).map(entry => entry.id),
    [navAndStage, stageA, stageB],
  );
});

test("Ruling A5: external plugins have 100% parity in sanitizePluginDirectory, rail declarations, companions, picker extend, and rail toggles", () => {
  const extCoreId = testPluginUuid("ruling-a5.ext-core");
  const extExtendId = testPluginUuid("ruling-a5.ext-extend");
  const extToolId = testPluginUuid("ruling-a5.ext-tool");
  const extAvailableId = testPluginUuid("ruling-a5.ext-available");
  const depId = testPluginUuid("ruling-a5.ext-dep");
  const raw: PluginDirectory = [
    {
      plugin_id: extCoreId, name: "External Core",
      companions: [depId], requires: [depId], dependency_reasons: { [depId]: "Needs dependency\nfor sync" },
      ui: { views: [{ view_id: "nav", slot: "navigator", title: "External Core", icon: "star", order: 15, group: "advance", rail: "core", pinned_default: true }] },
    },
    {
      plugin_id: extExtendId, name: "External Studio",
      ui: { views: [{ view_id: "nav", slot: "navigator", title: "External Studio", icon: "wand", order: 20, rail: "extend" }] },
    },
    {
      plugin_id: extToolId, name: "External Tool",
      ui: { views: [{ view_id: "app", slot: "stage", title: "External Tool", icon: "note", order: 25 }] },
    },
    {
      plugin_id: extAvailableId, name: "External Available",
      ui: { views: [{ view_id: "nav", slot: "navigator", title: "External Available", icon: "book", order: 30, group: "make" }] },
    },
  ];

  const clean = sanitizePluginDirectory(raw);
  const coreEntry = clean.find(entry => entry.plugin_id === extCoreId)!;
  assert.equal("chosen" in coreEntry, false);
  assert.equal(coreEntry.ui.views[0]!.rail, "core");
  assert.equal(coreEntry.ui.views[0]!.pinned_default, undefined, "pinned_default stays stripped for all plugins");
  assert.deepEqual(coreEntry.companions, [depId]);
  assert.deepEqual(coreEntry.requires, [depId]);
  assert.deepEqual(coreEntry.dependency_reasons, { [depId]: "Needs dependency for sync" });

  assert.equal(extendPluginIds(clean).has(extExtendId), true);
  const extendHtml = renderPickerExtend(primitives, [extExtendId], false, clean);
  assert.match(extendHtml, new RegExp(`data-work-surface-open="${extExtendId}"`));

  const combined: PluginDirectory = [...pagePluginDirectory(), ...clean];
  const enabled = [builtinPluginUuid("goals"), extCoreId, extExtendId, extToolId];
  const railHtml = renderPluginRail(primitives, enabled, combined);

  // External `rail: "core"` sits in core zone in declared order alongside built-in Goals when no user pins override it.
  assert.deepEqual(zoneOf(railHtml, "core"), [builtinPluginUuid("goals"), extCoreId]);
  // External `rail: "extend"` is kept out of the tool tiles (same as built-in extend surfaces).
  assert.equal(railHtml.includes(`data-plugin-tile="${extExtendId}"`), false);
  // External enabled stage-only plugin gets both beside and membership toggle buttons identically to built-in plugins.
  const extTile = tileHtml(railHtml, extToolId);
  assert.match(extTile, new RegExp(`data-rail-beside="${extToolId}"`));
  assert.match(extTile, new RegExp(`data-plugin-toggle="${extToolId}"[^>]*data-state="added"`));
  // External non-enabled plugin in directory is shown as addable (`is-available`) with `+` toggle, identical to built-ins.
  const availTile = tileHtml(railHtml, extAvailableId);
  assert.match(availTile, /class="plugin-rail-tile is-available"/);
  assert.match(availTile, new RegExp(`data-plugin-toggle="${extAvailableId}"[^>]*data-state="available"`));
  // Platform surfaces still carry no plugin membership toggle.
  assert.equal(tileHtml(railHtml, "artifacts").includes("data-plugin-toggle"), false);
  assert.equal(tileHtml(railHtml, "sessions").includes("data-plugin-toggle"), false);
  // Market cards read directory entries without filtering on `chosen`.
  assert.ok(pluginMarketCards(combined).some(card => card.id === builtinPluginUuid("goals")));
});

test("Ruling A5: fresh-Home navigation pins act strictly as initial seed data; user can freely unpin built-ins and pin/reorder external plugins", () => {
  const home = mkdtempSync(join(tmpdir(), "molis-ruling-a5-pins-"));
  try {
    const extStageId = testPluginUuid("ruling-a5.ext-stage-pin");
    const extNavId = testPluginUuid("ruling-a5.ext-nav-pin");
    const extStage: PluginDirectoryEntry = {
      plugin_id: extStageId, name: "External Stage",
      ui: { views: [{ view_id: "stage", slot: "stage", title: "External Stage", icon: "book" }] },
    };
    const extNav: PluginDirectoryEntry = {
      plugin_id: extNavId, name: "External Nav",
      ui: { views: [{ view_id: "nav", slot: "navigator", title: "External Nav", icon: "note", group: "make", order: 50 }] },
    };
    const directory: PluginDirectory = [...pagePluginDirectory(), extStage, extNav];
    const seed = () => defaultNavigationPinSeed(directory);

    // 1. Fresh Home: reading never creates home.db and returns initial seed order.
    assert.equal(readStoredNavigationPins(home), null);
    assert.equal(existsSync(join(home, "home", "home.db")), false);
    const initial = readNavigationPins(home, seed);
    assert.deepEqual(initial, [builtinPluginUuid("goals"), builtinPluginUuid("inbox"), builtinPluginUuid("feed")]);

    // 2. Unpinning a seeded built-in removes it and persists the user's choice.
    const afterUnpin = unpinNavigationPlugin(home, builtinPluginUuid("inbox"), seed);
    assert.deepEqual(afterUnpin, [builtinPluginUuid("goals"), builtinPluginUuid("feed")]);
    assert.deepEqual(readStoredNavigationPins(home), [builtinPluginUuid("goals"), builtinPluginUuid("feed")]);

    // 3. Pinning external plugins (both stage-only and navigator) and reordering ahead of built-ins works identically.
    pinNavigationPlugin(home, extStageId, seed);
    pinNavigationPlugin(home, extNavId, seed);
    const reordered = reorderNavigationPins(home, [extStageId, extNavId, builtinPluginUuid("goals")]);
    assert.deepEqual(reordered, [extStageId, extNavId, builtinPluginUuid("goals")]);
    assert.deepEqual(readNavigationPins(home, seed), [extStageId, extNavId, builtinPluginUuid("goals")]);

    // `seedNavigationPinsIfAbsent` never overwrites an existing user preference.
    assert.deepEqual(seedNavigationPinsIfAbsent(home, seed()), [extStageId, extNavId, builtinPluginUuid("goals")]);

    const enabled = [builtinPluginUuid("goals"), builtinPluginUuid("inbox"), builtinPluginUuid("feed"), extStageId, extNavId];
    const pinnedRail = renderPluginRail(primitives, enabled, directory, true, reordered);
    assert.deepEqual(zoneOf(pinnedRail, "core"), [extStageId, extNavId, builtinPluginUuid("goals")]);
    // Unpinned built-ins (Inbox, Feed) appear as ordinary tools under `advance` (`推进`), not forced into `core`.
    const inboxTile = tileHtml(pinnedRail, builtinPluginUuid("inbox"));
    assert.match(inboxTile, /data-rail-group="advance"/);
    assert.match(inboxTile, /data-rail-zone="tool"/);

    // 4. Unpinning ALL plugins (`[]`) persists empty list and never reverts to defaults.
    assert.deepEqual(writeNavigationPins(home, []), []);
    assert.deepEqual(readStoredNavigationPins(home), []);
    assert.deepEqual(readNavigationPins(home, seed), []);
    assert.deepEqual(seedNavigationPinsIfAbsent(home, seed()), []);
    const emptyPinnedRail = renderPluginRail(primitives, enabled, directory, true, []);
    assert.deepEqual(zoneOf(emptyPinnedRail, "core"), []);
    for (const id of ["goals", "inbox", "feed"] as const) {
      const tile = tileHtml(emptyPinnedRail, builtinPluginUuid(id));
      assert.match(tile, /data-rail-group="advance"/, `${id} remains grouped under advance when unpinned`);
      assert.match(tile, /data-rail-zone="tool"/, `${id} is an ordinary tool when unpinned`);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Ruling A5: /api/settings/navigation-pins serves fresh-Home seed, validates writes, and drives rendered project rail", { timeout: 60_000 }, async t => {
  const { origin, request, project } = await serveHomeRuntime(t);
  const created = await project("Navigation Pins Parity");
  const extUuid = testPluginUuid("ruling-a5.http-external");

  // 1. Fresh Home returns initial default seed AND matches rendered project page before any user write
  //    (even on a brand-new PEQ-12 default project where goals/inbox/feed are not yet enabled in the project).
  const initialRes = await request("/api/settings/navigation-pins");
  assert.equal(initialRes.status, 200);
  const initialBody = await initialRes.json() as { pinned: string[] };
  assert.deepEqual(initialBody.pinned, [builtinPluginUuid("goals"), builtinPluginUuid("inbox"), builtinPluginUuid("feed")]);
  const freshPageRes = await fetch(`${origin}/projects/${encodeURIComponent(created.project_id)}/`);
  assert.equal(freshPageRes.status, 200);
  assert.deepEqual(zoneTilesOf(await freshPageRes.text(), "core"), initialBody.pinned,
    "fresh-Home project page core rail matches GET /api/settings/navigation-pins default seed");

  // 2. Malformed payload is refused with 400.
  const badRes = await request("/api/settings/navigation-pins", { method: "PUT", body: { pinned: ['bad"key'] } });
  assert.equal(badRes.status, 400);
  assert.equal((await badRes.json() as { code?: string }).code, "actions.input_invalid");

  // 3. Reordering with an external UUID ahead of built-ins persists cleanly.
  const customOrder = [extUuid, builtinPluginUuid("pages"), builtinPluginUuid("goals")];
  const putRes = await request("/api/settings/navigation-pins", { method: "PUT", body: { pinned: customOrder } });
  assert.equal(putRes.status, 200);
  assert.deepEqual((await putRes.json() as { pinned: string[] }).pinned, customOrder);
  const getAfterPut = await request("/api/settings/navigation-pins");
  assert.equal(getAfterPut.status, 200);
  assert.deepEqual((await getAfterPut.json() as { pinned: string[] }).pinned, customOrder);

  // 4. Clearing all pins (`[]`) removes every built-in from the rendered project page's `core` zone.
  const clearRes = await request("/api/settings/navigation-pins", { method: "PUT", body: { pinned: [] } });
  assert.equal(clearRes.status, 200);
  assert.deepEqual((await clearRes.json() as { pinned: string[] }).pinned, []);
  const pageRes = await fetch(`${origin}/projects/${encodeURIComponent(created.project_id)}/`);
  assert.equal(pageRes.status, 200);
  const html = await pageRes.text();
  assert.deepEqual(zoneTilesOf(html, "core"), [], "unpinned Home renders zero plugins forced into the core zone");
});

test("Ruling A5: /api/settings/navigation-pins enforces assertAccountCurrent fence without writing to home.db", { timeout: 60_000 }, async t => {
  let fence: (() => void) | null = null;
  const env = await openTestHome(t, { assertAccountCurrent: () => { fence?.(); } });
  const putHeaders = (key: string) => ({
    origin: env.origin,
    "content-type": "application/json",
    "x-molis-work-control-token": env.controlToken,
    "x-molis-work-idempotency-key": key,
  });

  // 1. ActionError revocation refuses both GET and PUT with its refusal status and writes nothing to home.db.
  fence = () => { throw new ActionError("actions.unavailable", "the service is stopping", { text_key: "common.error.service-stopping" }); };
  const getRefused = await fetch(`${env.origin}/api/settings/navigation-pins`, {
    headers: { "x-molis-work-control-token": env.controlToken },
  });
  assert.equal(getRefused.status, 503);
  assert.equal((await getRefused.json() as { code?: string }).code, "actions.unavailable");

  const putRefused = await fetch(`${env.origin}/api/settings/navigation-pins`, {
    method: "PUT",
    headers: putHeaders("nav-pins-revoked-action-error"),
    body: JSON.stringify({ pinned: [] }),
  });
  assert.equal(putRefused.status, 503);
  assert.equal((await putRefused.json() as { code?: string }).code, "actions.unavailable");
  assert.equal(readStoredNavigationPins(env.home), null, "revoked PUT must not persist to home.db");

  // 2. Typed `space.changed` account switch mid-body returns 409 `space.changed` and writes nothing to home.db.
  let checks = 0;
  fence = () => {
    checks += 1;
    if (checks >= 2) throw new ActionError("space.changed", "SPACE_CHANGED", { kind: "conflict", text_key: "common.error.account-changed" });
  };
  const spaceSwitched = await fetch(`${env.origin}/api/settings/navigation-pins`, {
    method: "PUT",
    headers: putHeaders("nav-pins-space-changed"),
    body: JSON.stringify({ pinned: [builtinPluginUuid("goals")] }),
  });
  assert.equal(spaceSwitched.status, 409);
  assert.equal((await spaceSwitched.json() as { code?: string }).code, "space.changed");
  assert.equal(checks, 2, "PUT checks assertAccountCurrent both before and after readBody");
  assert.equal(readStoredNavigationPins(env.home), null, "space-switched PUT must not persist to home.db");

  // 3. Truly unexpected non-ActionError bubbles to sendUnhandledWebError (500 + diagnostic_id) and writes nothing.
  let unexpectedChecks = 0;
  fence = () => {
    unexpectedChecks += 1;
    if (unexpectedChecks >= 2) throw new Error("DISK_IO_FAILURE");
  };
  const unexpected = await fetch(`${env.origin}/api/settings/navigation-pins`, {
    method: "PUT",
    headers: putHeaders("nav-pins-unexpected-io"),
    body: JSON.stringify({ pinned: [builtinPluginUuid("goals")] }),
  });
  assert.equal(unexpected.status, 500);
  const unexpectedBody = await unexpected.json() as { diagnostic_id?: string };
  assert.equal(typeof unexpectedBody.diagnostic_id, "string");
  assert.equal(unexpectedChecks, 2);
  assert.equal(readStoredNavigationPins(env.home), null, "unexpected failure must not persist to home.db");
});
