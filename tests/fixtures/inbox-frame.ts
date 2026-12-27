import assert from "node:assert/strict";
import { inboxStageBody } from "../../plugins/native/inbox/dist/browser/workbench.js";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { inboxManifest } from "@molis-ai/molis-work-plugin-inbox";
import { ownerStageFacts, type MolisWorkWebView } from "../workbench-renderer-fixture.js";

const id = builtinPluginUuid("inbox");
export const withInboxText = <T>(run: () => T) => runWithLocale("zh", () => runWithRegisteredText(pluginPackageText(inboxManifest)!, run));
const draw = (page: { data?: unknown }, prefix: string) =>
  withInboxText(() => inboxStageBody(page, prefix, "zh"));

export function inboxFixture(view: MolisWorkWebView) {
  return draw({ data: ownerStageFacts(view).stage_data?.[id] }, view.route_prefix ?? "");
}

export async function readInboxFrame(webFetch: (path: string) => Promise<Response>, origin: string, prefix: string) {
  const reply = await webFetch(`${origin}${prefix}/api/stage/${id}`);
  assert.equal(reply.status, 200);
  const { page } = await reply.json() as { page: { data: unknown } };
  return draw(page, prefix);
}
