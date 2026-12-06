import { installChat } from "./chat.js";
import { installCommands } from "./commands.js";
import { installEditor } from "./editor.js";
import { installList } from "./list.js";
import { installLoad } from "./load.js";
import { installMaterial } from "./material.js";
import { createPage } from "./page.js";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { LingguangHost, Spark } from "./types.js";

/** The workbench calls this bundle as `(host) => …`: the build wraps the entry in that function. */
declare const host: LingguangHost;

/** 灵光's page: capture, list, edit, discard and the contextual brainstorm. The sparks themselves belong to the local host. */
function mountLingguang(): void {
  const workbench = document.querySelector<HTMLElement>("[data-lingguang=workbench]");
  if (!workbench) return;
  const life = host.mountPluginClient(workbench);
  if (!life) return;
  const page = createPage(host, life, workbench);
  if (typeof host.surfaceFor === "function" && !host.surfaceFor("goal")) {
    const goalButton = workbench.querySelector<HTMLElement>("[data-lingguang-to-goal]");
    if (goalButton) goalButton.hidden = true;
  }
  installEditor(page);
  installList(page);
  installLoad(page);
  installMaterial(page);
  installChat(page);
  installCommands(page);
  if (host.onRefresh) life.own(host.onRefresh(async ({ signal }) => {
    const { s, el } = page;
    await page.loadList(signal);
    if (s.conversation) { await page.refreshConversation(signal); return; }
    const selected = s.selected, base = s.editorBase;
    const clean = () => !signal.aborted && s.editorBase === base && !s.conversation && el.saveStatus.dataset.mwState === "saved";
    const summary = s.records.find(item => item.id === selected?.id);
    if (selected && summary && summary.updated_at !== selected.updated_at && clean()) {
      const { spark } = await page.request<{ spark: Spark }>("GET", `${page.api}/${encodeURIComponent(selected.id)}`, undefined, signal);
      if (clean() && spark.status === "inbox") page.fillEditor(spark);
    }
  }));
  life.whenVisible(() => () => { if (life.alive && !document.hidden) void page.leaveBlank().catch(() => {}); });
  void page.loadList().catch((error: unknown) => { page.listFailed(error); throw error; }).then(page.openWanted).catch((error: unknown) => page.showNote(messageOf(error), true));
}

mountLingguang();
