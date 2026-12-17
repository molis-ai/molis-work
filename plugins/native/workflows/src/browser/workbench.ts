import { icon, mountPluginStage } from "@molis-ai/molis-work-plugin-sdk/ui";

const uiText = globalThis.t;

export function mountWorkflowsWorkbench(root: HTMLElement): void {
  root.dataset.wfMode = "list";
  const t = uiText;
  mountPluginStage(root, {
    label: uiText.text("workflows.page.title"),
    dataset: "workflows",
    body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree wf-list" data-wf-list-pane>
      <header class="plugin-stage-chrome">
        <button class="mw-btn mw-btn--ghost tree-create" type="button" data-wf-action="new">${icon("plus")}<span>${t("workflows.ui.new-flow")}</span></button>
      </header>
      <p class="mw-alert mw-alert--info wf-gone" role="status" data-wf-gone hidden></p>
      <div data-wf-list aria-live="polite"><p class="wf-muted mw-loading">${t("workflows.ui.loading")}</p></div>
    </div>
    <div class="plugin-stage-workspace wf-workspace" data-wf-workspace hidden>
      <div class="wf-view" data-wf-view></div>
    </div>
    <div class="wf-pop" data-wf-pop popover="auto" role="dialog" aria-label="${t("workflows.ui.edit")}"></div>
    <dialog class="mw-dialog mw-dialog--form wf-dialog" data-wf-dialog aria-labelledby="wf-dialog-title">
      <form method="dialog" class="mw-form" data-wf-dialog-form>
        <header class="mw-form__header"><h2 id="wf-dialog-title" data-wf-dialog-title></h2><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-wf-action="dialog-close" aria-label="${t("workflows.ui.close")}">${icon("x")}</button></header>
        <div class="mw-form__body" data-wf-dialog-body></div>
        <p class="wf-error" role="alert" data-wf-dialog-error hidden></p>
        <footer class="mw-form__footer"><button class="mw-btn mw-btn--secondary" type="button" data-wf-action="dialog-close">${t("workflows.ui.cancel")}</button><button class="mw-btn mw-btn--primary" type="submit" data-wf-dialog-submit></button></footer>
      </form>
    </dialog>
    <p class="mw-toast wf-toast" role="status" data-wf-toast hidden></p>`,
  });
}
