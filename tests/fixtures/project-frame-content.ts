import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { pageTextScript } from "./page-text.js";
import { pageClientScript } from "./page-client-script.js";
import { renderSourceWorkbench } from "../../plugins/native/feed/dist/browser/workbench.js";
import { readFeedFrame } from "../workbench-renderer-fixture.js";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";

/** The link crawl follows the same project and owner reads as these pages' first browser paint. */
export async function projectFrameContent(origin: string, prefix: string, shell: string): Promise<string> {
  const shown = (plugin: string) => shell.includes(`data-work-surface="${builtinPluginUuid(plugin)}"`);
  const route = (path: string) => prefix + path;
  const stage = async (plugin: string) => {
    const response = await fetch(origin + route("/api/stage/" + builtinPluginUuid(plugin)));
    assert.equal(response.status, 200, plugin);
    return response;
  };
  const pages: string[] = [];
  if (shown("feed")) {
    const response = await stage("feed");
    pages.push(await readFeedFrame(response.clone(), prefix), await readFeedFrame(response, prefix, renderSourceWorkbench));
  }
  for (const plugin of ["schedule", "git", "images"].filter(shown)) {
    const initial = plugin === "schedule" ? (await (await stage(plugin)).json()).page : {};
    const painted = Symbol("painted");
    class Root {
      dataset = {};
      setAttribute() {}
      set innerHTML(html: string) { pages.push(html); throw painted; }
    }
    const root = new Root();
    const mount = runInNewContext(pageTextScript("zh", plugin) + ";\n" + pageClientScript(plugin), {
      HTMLElement: Root, window: {}, document: { documentElement: { lang: "zh" } },
    });
    try {
      mount({ root, pluginId: builtinPluginUuid(plugin), route, view: { initial },
        mount: { target_slot_id: "workbench.main" }, mountPluginClient: () => ({}) });
      assert.fail(plugin + " did not mount");
    } catch (error) { if (error !== painted) throw error; }
  }
  return pages.join("\n");
}
