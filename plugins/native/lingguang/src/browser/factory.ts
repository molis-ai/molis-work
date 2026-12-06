import { installChat } from "./chat.js";
import { installCommands } from "./commands.js";
import { installEditor } from "./editor.js";
import { installList } from "./list.js";
import { installLoad } from "./load.js";
import { installMaterial } from "./material.js";
import { createPage } from "./page.js";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { LingguangHost } from "./types.js";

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
  const off = host.onRefresh?.(async ({ target, signal }) => {
    // The host has already matched this frame's view_id. Aggregate-only notices do not read the directory.
    if (signal.aborted || (target?.topics && !target.topics.some(t => t === "self" || t.startsWith("view:")))) return;
    const subjects = target?.subjects, { s } = page;
    if (!subjects || subjects.some(subject => subject.kind === "lingguang_spark")) {
      if (subjects) { for (const subject of subjects) if (subject.kind === "lingguang_spark") s.fates.delete(subject.id); }
      else s.fates.clear();
      await page.loadList(undefined, signal);
      if (signal.aborted) return;
      if (s.selected && (!subjects || subjects.some(subject => subject.kind === "lingguang_spark" && subject.id === s.selected?.id))) await page.refreshEditor(signal);
    }
    const chat = s.conversation;
    if (!signal.aborted && chat && (!subjects || subjects.some(subject => subject.kind === "lingguang_conversation" && subject.id === chat.id
      || subject.kind === "lingguang_spark" && chat.spark_ids.includes(subject.id)))) await page.refreshChat(signal);
  });
  if (off) life.own(off);
  life.whenVisible(() => () => { if (life.alive && !document.hidden) void page.leaveBlank().catch(() => {}); });
  void page.loadList().catch((error: unknown) => { page.listFailed(error); throw error; }).then(page.openWanted).catch((error: unknown) => page.showNote(messageOf(error), true));
}

mountLingguang();
