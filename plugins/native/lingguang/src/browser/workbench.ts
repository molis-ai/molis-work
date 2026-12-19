import { icon, mountPluginStage, renderButton, renderSelectionBar } from "@molis-ai/molis-work-plugin-sdk/ui";

const uiText = globalThis.t;

export function mountLingguangWorkbench(root: HTMLElement): void {
  mountPluginStage(root, {
    label: uiText.text("lingguang.page.title"),
    dataset: "lingguang",
    body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-lingguang="directory">
      <header class="plugin-stage-chrome lingguang-stage-chrome">
        <button class="mw-btn mw-btn--ghost tree-create" type="button" data-lingguang-capture>${icon("plus")}<span>${uiText("lingguang.action.capture")}</span></button>
        <button class="mw-btn mw-btn--ghost" type="button" data-lingguang-import-file title="${uiText("lingguang.action.import-hint")}">${icon("upload")}<span>${uiText("lingguang.action.import")}</span></button>
        <button class="mw-btn mw-btn--ghost" type="button" data-lingguang-read-link title="${uiText("lingguang.action.link-hint")}">${icon("link")}<span>${uiText("lingguang.action.link")}</span></button>
        <input type="file" data-lingguang-file accept=".txt,.md,.markdown,.csv,.json,.html,.htm,.pdf,image/*,text/*" hidden>
      </header>
      <div class="mw-empty" data-lingguang-empty hidden>
        <span class="mw-empty__mark">${icon("idea")}</span>
        <strong>${uiText("lingguang.empty.title")}</strong>
        <p>${uiText("lingguang.empty.hint")}</p>
        <p data-placement-target></p>
        <button class="mw-btn mw-btn--primary" type="button" data-lingguang-capture>${icon("plus")}<span>${uiText("lingguang.empty.capture")}</span></button>
      </div>
      <p class="lingguang-placement-line" data-placement-target></p>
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
      <div class="plugin-stage-detail-bar">
        <button class="plugin-stage-back" type="button" data-lingguang-back aria-label="${uiText("lingguang.editor.back")}" title="${uiText("lingguang.editor.back")}">${icon("chevron-right")}</button>
        <div class="plugin-stage-about">
          <h1 data-lingguang-editor-title>${uiText("lingguang.page.title")}</h1>
          <span data-lingguang-save-status role="status" aria-live="polite"></span>
          <span data-placement-slot data-placement-saved="off"></span>
        </div>
        <div class="mw-toggle-group mw-stage-tabs lingguang-views" data-slot="toggle-group" role="tablist" aria-label="${uiText("lingguang.view.label")}" data-lingguang-views data-lingguang-one>
          <button class="mw-toggle is-current" type="button" role="tab" aria-selected="true" data-lingguang-text>${uiText("lingguang.editor.body-label")}</button>
          <button class="mw-toggle" type="button" role="tab" aria-selected="false" data-lingguang-brainstorm-current>${uiText("lingguang.action.brainstorm")}</button>
        </div>
        <button class="mw-btn mw-btn--secondary" type="button" data-lingguang-ask-toggle data-lingguang-one aria-expanded="false" aria-controls="lingguang-ask" aria-label="${uiText("lingguang.assistant.hand")}">${icon("sparkles")}<span>${uiText("lingguang.assistant.hand")}</span></button>
        <details class="plugin-stage-more" name="lingguang-bar-menu" data-lingguang-keep-group data-lingguang-one>
          <summary class="mw-btn mw-btn--secondary"><span>${uiText("lingguang.convert.menu")}</span>${icon("chevron-down")}</summary>
          <div class="plugin-stage-more-actions">
            <button class="mw-btn mw-btn--ghost" type="button" data-lingguang-to-doc title="${uiText("lingguang.convert.doc-hint")}">${uiText("lingguang.convert.doc")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-lingguang-to-jelly title="${uiText("lingguang.convert.jelly-hint")}">${uiText("lingguang.convert.jelly")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-lingguang-to-goal title="${uiText("lingguang.convert.goal-hint")}">${uiText("lingguang.convert.goal")}</button>
            <button class="mw-btn mw-btn--ghost" type="button" data-lingguang-todo data-context-intake="todo">${uiText("lingguang.convert.todo")}</button>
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
        <input class="mw-input" data-lingguang-ask-input autocomplete="off" aria-label="${uiText("lingguang.assistant.ask")}" placeholder="${uiText("lingguang.assistant.ask")}">
        <button class="mw-btn mw-btn--secondary" type="button" data-lingguang-ask-bring>${uiText("lingguang.assistant.bring")}</button>
        <button class="mw-btn mw-btn--primary" type="submit">${uiText("lingguang.assistant.hand")}</button>
        <p class="lingguang-hint">${uiText("lingguang.assistant.note")}</p>
      </form>
      <div class="lingguang-editor" data-lingguang-pane="editor" data-draft-kept>
        <input class="mw-input lingguang-title" data-lingguang-title autocomplete="off" aria-label="${uiText("lingguang.editor.title-label")}" placeholder="${uiText("lingguang.editor.title-placeholder")}">
        <textarea class="mw-textarea lingguang-body" data-lingguang-body data-fit rows="12" aria-label="${uiText("lingguang.editor.body-label")}" placeholder="${uiText("lingguang.editor.body-placeholder")}"></textarea>
      </div>
      <div class="lingguang-chat" data-lingguang-pane="chat" hidden>
        <div class="lingguang-talk" data-lingguang-talk>
          <div class="lingguang-context" data-lingguang-context></div>
          <div data-lingguang-messages></div>
          <p class="lingguang-hint lingguang-talk-start">${uiText("lingguang.chat.start")}</p>
        </div>
        <form class="lingguang-chat-form" data-lingguang-chat>
          <textarea class="mw-textarea" data-lingguang-chat-input data-fit rows="1" aria-label="${uiText("lingguang.chat.input")}" placeholder="${uiText("lingguang.chat.input")}"></textarea>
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
        <label class="lingguang-link-field">${uiText("lingguang.link.label")}<input class="mw-input" type="url" data-lingguang-link-input placeholder="https://" autocomplete="off"></label>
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
