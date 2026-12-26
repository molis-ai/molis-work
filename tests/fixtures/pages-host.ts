import { buildSync } from "esbuild";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { chinesePagePacks, pageTextForPacks } from "./page-text-packs.js";
import { pageRequest } from "./page-request.js";
import type { fakeLifetime } from "./fake-client-lifetime.js";

export const PAGES_PLUGIN_ID = "94020ba8-1177-4976-a21a-f2ee58b702e2";

const packs = chinesePagePacks("pages"), zh = pageTextForPacks("zh", packs);
// The page reads its words through the SDK's own context too, as the frame installs it.
installTextForTest({ locale: "zh", packs });

/**
 * The host a Pages client is given, over a fake mount scope: the page's real request helper (`molisWorkRequest`) sends through the
 * `fetch` the test installs on `globalThis` (looked up when a request is made), `pluginRoute` is the Manifest identity's path,
 * and `projectId` is the function the frame gives (the current project, or empty).
 */
export function pagesHost(lifetime: ReturnType<typeof fakeLifetime>, overrides: Record<string, unknown> = {}) {
  const request = pageRequest({ fetch: (input, init) => globalThis.fetch(input, init as RequestInit), origin: "http://pages.test", token: () => "t", newKey: () => "k-0000001", readText: zh });
  Object.assign(globalThis, { molisWorkRequest: request });
  return {
    route: (path: string) => path, pluginRoute: (path: string) => `/api/plugins/${PAGES_PLUGIN_ID}${path}`, pluginId: PAGES_PLUGIN_ID,
    projectId: () => "project-pages", readRefusal: () => "", messages: { send() {}, listen: () => () => {} },
    mountPluginClient: lifetime.mount, view: lifetime.view, confirmBox: async () => false, ...overrides,
  };
}

// Keep editor transport controllable while exercising the same frame entry as the browser.
const bundle = buildSync({ entryPoints: ["plugins/native/pages/src/browser/client.ts"], bundle: true,
  platform: "browser", format: "iife", globalName: "client", write: false }).outputFiles[0]!.text;
export function mountPagesClient(host: ReturnType<typeof pagesHost>) {
  const mount = Function(bundle + "\nreturn client.pagesClient;")();
  mount(host, (window as unknown as { editor: unknown }).editor);
}
