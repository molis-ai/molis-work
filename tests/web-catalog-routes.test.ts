import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { CATALOG_ROUTES } from "../apps/local-host/dist/web-catalog.js";

// What the table lists, in the order it is tried, the platform's own pages included from their one registration.
const catalogRouteIds = CATALOG_ROUTES.map(route => route.id);

// W5-10 batch G: handleLocalCatalogWebRequest became an ordered route table, in the shape of W5-07's. What answers each address is
// pinned by web-route-table.test.ts; this pins the order the addresses are tried in, which that list of requests cannot see for
// the entries that only differ by method or a shared prefix: the settings redirect before everything, the generic settings pages
// before the plugin-named ones, the project index last. The unified input's two (K2: the composer's sources and drafts) come right
// after the search, the other address its menus call. The runtime overview answers one address of its own, just before the project index.
test("the catalog's addresses are tried in the order they always were, each entry under its own name", () => {
  assert.deepEqual(catalogRouteIds, [
    "settings-address", "project-lines", "search", "sessions", "memory", "composer-sources", "composer-drafts", "placement", "observation-ui", "observation-api", "evaluation-api", "functions", "blueprints", "onboarding",
    "component-board", "settings-home", "model-preferences", "model-settings", "settings-page", "plugin-settings-page", "connector-connections",
    "web-search-settings", "connector-methods", "connectors-settings", "mcp-action-settings", "mcp-personal-access", "runtime-settings", "recent-deletions", "storage-use", "project-settings", "pty-client", "health", "overview-read", "project-index",
  ]);
  assert.equal(new Set(catalogRouteIds).size, catalogRouteIds.length);
});
