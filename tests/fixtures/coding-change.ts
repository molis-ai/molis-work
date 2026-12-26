import assert from "node:assert/strict";
import { pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import type { ActionLocale } from "@molis-ai/molis-work-contracts/platform/actions";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { drawChange, drawIntegration, type ChangeData } from "../../plugins/native/coding/dist/browser/change-view.js";

function page<T>(locale: ActionLocale, draw: () => T) {
  return runWithLocale(locale, () => runWithRegisteredText(pluginPackageText(codingManifest)!, draw));
}

/** Exercise the page renderer on a real action response, keeping the wire data distinct. */
export function changeView(data: ChangeData, index: number, net = false, layout = "unified", locale: ActionLocale = "zh") {
  assert.ok(!("html" in data) && !("patch" in data) && !("view_mode" in data) && !("net_groups" in data));
  return page(locale, () => ({ ...data, ...drawChange(data, index, net, layout) }));
}

export function integrationView(file: Parameters<typeof drawIntegration>[0], locale: ActionLocale = "zh") {
  assert.ok(!("diff_html" in file));
  return page(locale, () => drawIntegration(file));
}
