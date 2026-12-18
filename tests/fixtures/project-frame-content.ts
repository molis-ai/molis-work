import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { pageTextScript } from "./page-text.js";
import { pageClientScript } from "./page-client-script.js";
import { renderSourceWorkbench } from "../../plugins/native/feed/dist/browser/workbench.js";
import { readFeedFrame } from "../workbench-renderer-fixture.js";
import { readGoalDocument, readGoalsStage, goalsFirstPaint } from "./goals-stage.js";
import { codingFirstPaint } from "../coding-page.js";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";

/** Follow the project pages' first paint and the active Goal's on-demand document. */
export async function projectFrameContent(origin: string, prefix: string, shell: string, address = prefix + "/"): Promise<string> {
  const shown = (plugin: string) => shell.includes(`data-work-surface="${builtinPluginUuid(plugin)}"`);
  const route = (path: string) => prefix + path;
  const stage = async (plugin: string) => {
    const response = await fetch(origin + route("/api/stage/" + builtinPluginUuid(plugin)));
    assert.equal(response.status, 200, plugin);
    return response;
  };
  const pages: string[] = [];
  const project = decodeURIComponent(prefix.split("/").at(-1)!);
  const documentPath = prefix + "/goals/";
  if (shown("goals")) {
    const path = new URL(address, origin).pathname;
    const goal_id = path.startsWith(documentPath) ? decodeURIComponent(path.slice(documentPath.length)) : undefined;
    const initial = await readGoalsStage(origin + prefix, { collection: "current", ...(goal_id ? { goal_id } : {}) });
    pages.push(goalsFirstPaint(initial, project, project).html);
    // The board loads a document only when opened. Its children link to further Goal pages.
    const active = initial.data?.collection.active_goal_id;
    if (!goal_id && active) pages.push(await readGoalDocument(origin + prefix, project, active));
  }
  if (address !== prefix + "/") return pages.join("\n");
  if (shown("coding")) {
    const { page } = await (await stage("coding")).json();
    pages.push(codingFirstPaint(project, page.data));
  }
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
