import assert from "node:assert/strict";
import test from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import * as view from "@molis-ai/molis-work-plugin-goals/page";

installHostUiText();
const text = pluginPackageText(goalsManifest);
assert.ok(text);

export const withGoalLocale = <T>(tag: string, draw: () => T): T => runWithLocale(tag, () => runWithRegisteredText(text, draw));
export const testGoalUi = (name: string, run: () => void | Promise<void>) => test(name, () => withGoalLocale("zh", run));

/** Exercise the same renderers that the browser frame composes with its registered dictionary. */
export const goalsRenderers = {
  tree: view.createTreeRenderer, status: view.createStatusRenderer, factors: view.createFactorsRenderer,
  momentum: view.createMomentumRenderer, dialogs: view.createDialogsRenderer, relation: view.createRelationRenderer,
  document: view.createDocumentRenderer, context: view.createContextRenderer, policy: view.createPolicyRenderer,
};
