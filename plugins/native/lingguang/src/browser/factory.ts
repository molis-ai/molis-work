import { icon, mountPluginStage, renderButton, renderMenuItem, renderPageHead, renderSelectionBar } from "@molis-ai/molis-work-plugin-sdk/ui";
import { HANDOVER_MESSAGE_LIMIT, installChat, installMaterial } from "./chat.js";
import { installCommands } from "./commands.js";
import { installEditor } from "./editor.js";
import { installList, installLoad } from "./list.js";
import { createPage, type LingguangHost, type Spark } from "./page.js";

const uiText = globalThis.t;

function mountLingguangWorkbench(root: HTMLElement, side: boolean): void {
  const back = `<button class="plugin-stage-back" type="button" data-lingguang-back aria-label="${uiText("lingguang.editor.back")}" title="${uiText("lingguang.editor.back")}">${icon("chevron-right")}</button>`;
  const title = `<textarea class="mw-textarea lingguang-title" data-lingguang-title data-fit rows="1" autocomplete="off" aria-label="${uiText("lingguang.editor.title-label")}" placeholder="${uiText("lingguang.editor.title-placeholder")}"></textarea>`;
  const about = `<div class="plugin-stage-about">
    <h1 data-lingguang-editor-title>${uiText("lingguang.page.title")}</h1>
    <span data-lingguang-save-status role="status" aria-live="polite"></span>
    <span data-placement-slot data-placement-saved="off"></span>
  </div>`;
  mountPluginStage(root, {
    label: uiText.text("lingguang.page.title"),
    dataset: "lingguang",
    body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-lingguang="directory">
      ${renderPageHead({ directory: true, title: uiText.text("lingguang.directory.name"), actions: renderButton({ label: uiText.text("lingguang.action.capture"), icon: "plus", variant: "primary", attrs: { "data-lingguang-capture": "" } }),
        more: { id: "lingguang-page-more", help: true, items: renderMenuItem({ label: uiText.text("lingguang.action.import"), description: uiText.text("lingguang.action.import-hint"), iconName: "upload", attrs: { "data-lingguang-import-file": "" } })
          + renderMenuItem({ label: uiText.text("lingguang.action.link"), description: uiText.text("lingguang.action.link-hint"), iconName: "link", attrs: { "data-lingguang-read-link": "" } }) } })}
      <input type="file" data-lingguang-file accept=".txt,.md,.markdown,.csv,.json,.html,.htm,.pdf,image/*,text/*" hidden>
      <div class="mw-empty" data-lingguang-empty hidden>
        <span class="mw-empty__mark">${icon("idea")}</span>
        <strong>${uiText("lingguang.empty.title")}</strong>
        <p>${uiText("lingguang.empty.hint")}</p>
        <p data-placement-target></p>
        <button class="mw-btn mw-btn--primary" type="button" data-lingguang-capture>${icon("plus")}<span>${uiText("lingguang.empty.capture")}</span></button>
      </div>
      <p class="mw-placement-line" data-placement-target></p>
      <div data-lingguang-rows role="listbox" aria-multiselectable="true" aria-label="${uiText("lingguang.page.title")}"></div>
      <button type="button" class="mw-btn mw-btn--ghost" data-lingguang-more hidden>${uiText("lingguang.list.more")}</button>
      ${renderSelectionBar({ count: "", label: uiText.text("lingguang.list.picked"), clearLabel: uiText.text("lingguang.action.clear"), hidden: true, attrs: { "data-lingguang-selection": "" },
        actions: [
          renderButton({ label: uiText.text("lingguang.action.brainstorm"), variant: "ghost", size: "sm", attrs: { "data-lingguang-brainstorm": "" } }),
          renderButton({ label: uiText.text("lingguang.action.copy"), variant: "ghost", size: "sm", attrs: { "data-lingguang-dispatch": "" } }),
          renderButton({ label: uiText.text("lingguang.action.discard"), variant: "ghost", size: "sm", attrs: { "data-lingguang-discard": "" } }),
        ].join("") })}
    </div>
    <div class="plugin-stage-workspace" data-lingguang-stage-workspace hidden>
      ${side ? `<div class="lingguang-heading">${back}${title}${about}</div>` : ""}
      <div class="plugin-stage-detail-bar">
        ${side ? "" : back + about}
        <div class="mw-toggle-group mw-stage-tabs lingguang-views" data-slot="toggle-group" data-view-switch role="tablist" aria-label="${uiText("lingguang.view.label")}" data-lingguang-views data-lingguang-one>
          <button class="mw-toggle is-current" type="button" role="tab" aria-selected="true" data-lingguang-text>${uiText("lingguang.editor.body-label")}</button>
          <button class="mw-toggle" type="button" role="tab" aria-selected="false" data-lingguang-brainstorm-current>${side ? icon("sparkles") : ""}${uiText("lingguang.action.brainstorm")}</button>
        </div>
        <button class="mw-btn mw-btn--secondary" type="button" data-lingguang-ask-toggle data-lingguang-one aria-expanded="false" aria-controls="lingguang-ask" aria-label="${uiText("lingguang.assistant.hand")}">${icon(side ? "send" : "sparkles")}<span>${uiText("lingguang.assistant.hand")}</span></button>
        <details class="plugin-stage-more" name="lingguang-bar-menu" data-lingguang-keep-group data-lingguang-one>
          <summary class="mw-btn mw-btn--secondary"><span>${uiText("lingguang.convert.menu")}</span>${icon("chevron-down")}</summary>
          <div class="plugin-stage-more-actions">
            <button class="mw-btn mw-btn--ghost" type="button" data-lingguang-to-doc title="${uiText("lingguang.convert.doc-hint")}">${uiText("lingguang.convert.doc")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-lingguang-to-jelly title="${uiText("lingguang.convert.jelly-hint")}">${uiText("lingguang.convert.jelly")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-lingguang-to-goal title="${uiText("lingguang.convert.goal-hint")}">${uiText("lingguang.convert.goal")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-lingguang-to-other>${uiText("lingguang.convert.other")}</button>
          </div>
        </details>
        <details class="plugin-stage-more" name="lingguang-bar-menu" data-lingguang-one>
          <summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${uiText("lingguang.more.aria")}" title="${uiText("lingguang.more.aria")}">${icon("more")}</summary>
          <div class="plugin-stage-more-actions">
            <button class="mw-btn mw-btn--ghost" type="button" data-lingguang-dispatch-current>${uiText("lingguang.action.copy")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-lingguang-discard-current data-stage-danger>${uiText("lingguang.action.discard")}</button>
          </div>
        </details>
      </div>
      <form class="lingguang-ask" id="lingguang-ask" data-lingguang-ask hidden>
        <textarea class="mw-textarea" data-lingguang-ask-input data-fit rows="1" autocomplete="off" aria-label="${uiText("lingguang.assistant.ask")}" placeholder="${uiText("lingguang.assistant.ask")}"></textarea>
        <button class="mw-btn mw-btn--secondary" type="button" data-lingguang-ask-bring>${uiText("lingguang.assistant.bring")}</button>
        <button class="mw-btn mw-btn--primary" type="submit">${uiText("lingguang.assistant.hand")}</button>
        <p class="lingguang-hint">${uiText("lingguang.assistant.note", { limit: HANDOVER_MESSAGE_LIMIT })}</p>
      </form>
      <div class="lingguang-editor" data-lingguang-pane="editor">
        ${side ? "" : title}
        <textarea class="mw-textarea lingguang-body" data-lingguang-body data-fit rows="12" aria-label="${uiText("lingguang.editor.body-label")}" placeholder="${uiText("lingguang.editor.body-placeholder")}"></textarea>
      </div>
      <div class="lingguang-chat" data-lingguang-pane="chat" hidden>
        <div class="lingguang-talk" data-lingguang-talk>
          <div class="lingguang-context" data-lingguang-context></div>
          <div data-lingguang-messages></div>
          <p class="lingguang-hint lingguang-talk-start">${uiText("lingguang.chat.start")}</p>
        </div>
        <form class="lingguang-chat-form" data-lingguang-chat>
          <p class="lingguang-hint" id="lingguang-chat-scope">${uiText("lingguang.chat.scope")}</p>
          <textarea class="mw-textarea" data-lingguang-chat-input data-fit rows="1" aria-describedby="lingguang-chat-scope" aria-label="${uiText("lingguang.chat.input")}" placeholder="${uiText("lingguang.chat.input")}"></textarea>
          <button class="mw-btn mw-btn--secondary" type="button" data-lingguang-chat-stop hidden>${uiText("lingguang.chat.stop")}</button>
          <button class="mw-btn mw-btn--primary" type="submit">${uiText("lingguang.chat.send")}</button>
        </form>
      </div>
    </div>
    <p class="lingguang-note" data-lingguang-note role="status" hidden></p>
    <dialog class="mw-dialog creative-confirm" data-lingguang-reading aria-label="${uiText("lingguang.reading.title")}">
      <form class="creative-confirm-form" method="dialog">
        <p class="lingguang-reading"><span class="mw-spinner" aria-hidden="true"></span><span data-lingguang-reading-text>${uiText("lingguang.reading.loading")}</span></p>
        <p class="lingguang-hint">${uiText("lingguang.reading.note")}</p>
        <div class="creative-confirm-actions"><button class="mw-btn mw-btn--ghost" value="cancel">${uiText("lingguang.dialog.cancel")}</button></div>
      </form>
    </dialog>
    <dialog class="mw-dialog creative-confirm" data-lingguang-link aria-label="${uiText("lingguang.action.link")}">
      <form class="creative-confirm-form" method="dialog">
        <label class="lingguang-link-field">${uiText("lingguang.link.label")}<textarea class="mw-textarea" inputmode="url" rows="2" data-lingguang-link-input placeholder="https://" autocomplete="off" spellcheck="false"></textarea></label>
        <div class="creative-confirm-actions">
          <button class="mw-btn mw-btn--ghost" type="button" data-lingguang-link-cancel>${uiText("lingguang.dialog.cancel")}</button>
          <button class="mw-btn mw-btn--primary" value="ok">${uiText("lingguang.link.read")}</button>
        </div>
      </form>
    </dialog>
    <dialog class="mw-dialog creative-confirm" data-lingguang-confirm>
      <form class="creative-confirm-form" method="dialog">
        <p data-confirm-text></p>
        <div class="creative-confirm-actions">
          <button class="mw-btn mw-btn--ghost" value="cancel">${uiText("lingguang.dialog.cancel")}</button>
          <button class="mw-btn mw-btn--danger" value="ok" data-confirm-ok>${uiText("lingguang.action.discard")}</button>
        </div>
      </form>
    </dialog>

  ` });
}

/** 灵光's page: capture, list, edit, discard and the contextual brainstorm. The sparks themselves belong to the local host. */
export default function mountLingguang(host: LingguangHost): void {
  host.bindDirectoryPage?.({ capability_id: "lingguang.directory.list", title: globalThis.t.text("lingguang.directory.name"), nativeList: true });
  const { root: workbench } = host;
  const life = host.mountPluginClient(workbench);
  if (!life) return;
  workbench.toggleAttribute("data-lingguang-side", host.side);
  mountLingguangWorkbench(workbench, host.side);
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
  if (host.onRefresh) life.own(host.onRefresh(async ({ target, signal }) => {
    const { s } = page;
    await page.loadList(signal);
    if (s.conversation) { await page.refreshConversation(signal); return; }
    const selected = s.selected, base = s.editorBase;
    const clean = () => !signal.aborted && s.editorBase === base && !s.conversation && s.saveState === "saved";
    const summary = s.records.find(item => item.id === selected?.id);
    // A change that names other sparks leaves the open one as it is shown; its own save still meets any unseen edit.
    const named = !target?.subjects?.length || target.subjects.some(subject => subject.kind === "lingguang_spark" && subject.id === selected?.id);
    if (selected && summary && named && summary.updated_at !== selected.updated_at && clean()) {
      const { spark } = await page.request<{ spark: Spark }>("GET", `${page.api}/${encodeURIComponent(selected.id)}`, undefined, signal);
      if (clean() && spark.status === "inbox") page.fillEditor(spark);
    }
  }));
  life.whenVisible(() => () => { if (life.alive && !document.hidden) void page.leaveBlank().catch(() => {}); });
  void page.loadList().then(() => page.openWanted(), (error: unknown) => { page.listFailed(error); }).catch((error: unknown) => page.showFailure(error));
}
