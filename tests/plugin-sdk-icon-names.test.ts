import { declarationIssues } from "./fixtures/declaration-manifest.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { registeredIconNames } from "@molis-ai/molis-work-design-system";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { parsePluginPackage } from "@molis-ai/molis-work-plugin-runtime";
import { PLUGIN_ICON_NAMES } from "@molis-ai/molis-work-plugin-sdk/ui";
import { todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { pluginInstallActions, readCodePackage } from "@molis-ai/molis-work-app-local-host/testing";
import { PACKAGE_PLUGIN_ID, packageAuthor, packageFiles, payloadOf, codeBundle, type PackageFiles } from "./fixtures/code-package.js";
import { fixture as homeFixture, sandboxTimeout, person, ref } from "./fixtures/home-sandbox.js";

// BL-713 (PG-011; specs/archive/repository-anti-corruption/slices/pg011-pg017-remaining.md §5): a view's `icon` is a name from the platform's
// icon set. The set lives in the SDK as a list a Manifest is checked against, and the host's sprite must draw every name in it.

const withViewIcon = (icon: unknown): PluginManifest => {
  const [first, ...rest] = todoManifest.ui.views!;
  return { ...todoManifest, ui: { ...todoManifest.ui, views: [{ ...first!, icon: icon as string }, ...rest] } };
};

test("RAC-2653 the SDK's list of icon names is exactly the glyphs the host's sprite draws", () => {
  assert.deepEqual([...PLUGIN_ICON_NAMES].sort(), [...registeredIconNames()].sort());
  assert.equal(new Set(PLUGIN_ICON_NAMES).size, PLUGIN_ICON_NAMES.length, "no name twice");
});

test("RAC-2625 a view icon outside the platform's set is refused when the Manifest is read, and the message names it", () => {
  const accepted = withViewIcon("book");
  assert.deepEqual(parsePluginManifest(accepted), accepted, "a name in the set reads back unchanged");
  const refused = withViewIcon("not-a-glyph");
  assert.throws(() => parsePluginManifest(refused),
    (error: unknown) => error instanceof ActionError && error.code === "plugin.declaration_invalid" && declarationIssues(error).includes("not-a-glyph") && declarationIssues(error).includes("is not in the platform icon set"));
  // A value that is not a valid icon declaration (not a string or `{ svg_path }`, or blank) is refused with one message, not two.
  for (const notAName of [7, " "]) {
    assert.throws(() => parsePluginManifest(withViewIcon(notAName)),
      (error: unknown) => error instanceof ActionError && error.code === "plugin.declaration_invalid" && declarationIssues(error) === `View ${todoManifest.ui.views![0]!.view_id} icon must be a platform icon name or { svg_path }`,
      `${JSON.stringify(notAName)} is not a name`);
  }
});

/** The fixture code package with one stage view, naming `icon`, which its code delivers. */
const stageIcon = (icon: string) => (files: PackageFiles, manifest: PluginManifest) => {
  const contribution_id = `${manifest.plugin_uuid}.notes`;
  manifest.ui = { contributions: [contribution_id], views: [{ view_id: "notes", slot: "stage", title: "Notes", icon }] };
  files["index.mjs"] = files["index.mjs"]!.replace("views: []",
    `views: [{ descriptor: { contribution_id: ${JSON.stringify(contribution_id)}, kind: "primary-page", label: "Notes", slots: [] } }]`);
};
const outsideTheSet = (error: unknown) => error instanceof ActionError && error.code === "plugin.declaration_invalid" && declarationIssues(error).includes("not-a-glyph") && declarationIssues(error).includes("is not in the platform icon set");

test("RAC-2625 readCodePackage reads the Manifest itself: given an unverified payload that names an icon outside the set, it refuses it", () => {
  const { files, manifest } = packageFiles("example", stageIcon("not-a-glyph"));
  // readCodePackage hands the SDK's own refusal on (its words are `common.error.invalid`); the problem that names the icon rides in `details.problems`.
  assert.throws(() => readCodePackage(payloadOf(manifest, files)), (error: unknown) => error instanceof ActionError && error.code === "plugin.declaration_invalid" && error.text_key === "common.error.invalid"
    && (error.details?.problems as readonly { reason: string }[] | undefined)?.some(problem => problem.reason.includes("not-a-glyph") && problem.reason.includes("is not in the platform icon set")) === true);
  const set = packageFiles("example", stageIcon("book"));
  assert.equal(readCodePackage(payloadOf(set.manifest, set.files)).manifest.ui.views![0]!.icon, "book", "a name in the set reads back");
});

test("RAC-2625 a package that names an icon outside the platform's set is refused at package parsing and at the Host's preview, and one that names a set icon installs", sandboxTimeout, async t => {
  assert.throws(() => parsePluginPackage(codeBundle(packageAuthor(), stageIcon("not-a-glyph"))), outsideTheSet, "package parsing refuses an icon outside the set");
  const h = await homeFixture(t);
  const { files, manifest } = packageFiles("example", stageIcon("not-a-glyph"));
  await assert.rejects(h.projectClient().invoke(person(), ref(pluginInstallActions.preview), { bundle: { payload: payloadOf(manifest, files) } }),
    outsideTheSet, "the Host reads the Manifest of what it is given, whoever made it");
  const { installed } = await h.install(codeBundle(packageAuthor(), stageIcon("book")));
  assert.equal((installed as { plugin_id: string }).plugin_id, PACKAGE_PLUGIN_ID, "a name in the set installs");
});
