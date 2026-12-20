import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { currentProjectId, sessionsApi, type SessionScopeWithMeta } from "./api.js";
import { firstTools, toolChoices } from "./scope-sheet.js";

const uiText = globalThis.t;

export function firstRead(container: HTMLElement, scope: SessionScopeWithMeta, saved: (next: SessionScopeWithMeta) => void): void {
  const project = currentProjectId() || scope.project_ai_reads[0]?.project.project_id;
  const linked = scope.project_ai_reads.some(r => r.directories.length > 0);
  const settings = project ? `/projects/${encodeURIComponent(project)}/settings/workspaces` : "/projects";
  container.innerHTML = `<form class="sessions-first">
    <p>${uiText("workbench.sessions.onboarding-body")}</p>
    <fieldset><legend>${uiText("workbench.sessions.onboarding-title")}</legend>${firstTools(scope)}</fieldset>
    <fieldset><legend>${uiText("workbench.sessions.dir-scope-heading")}</legend><div class="sessions-first-modes">
      <label><input type="radio" name="sessions-initial" value="linked_projects" checked>${uiText("workbench.sessions.dir-linked-only")}</label>
      <label><input type="radio" name="sessions-initial" value="all">${uiText("workbench.sessions.dir-all")}</label>
    </div>${linked ? "" : `<p data-first-missing><a href="${settings}">${uiText("workbench.sessions.link-folder")}</a></p>`}
    <p data-first-all hidden>${uiText("workbench.sessions.dir-all-hint")}</p></fieldset>
    <div role="alert" data-first-error></div>
    <footer><button type="button" class="sessions-link" data-sessions-open-scope="project_ai_read">${icon("lock")}${uiText("workbench.sessions.separate-permit")}</button>
      <button class="mw-btn mw-btn--primary" type="submit" data-first-read disabled>${uiText("workbench.sessions.read")}</button></footer>
    <button type="button" class="sessions-link" data-sessions-open-scope="tools">${uiText("workbench.sessions.choose-read-scope")}</button>
  </form>`;
  const form = container.querySelector("form")!;
  const button = form.querySelector<HTMLButtonElement>("[data-first-read]")!;
  const all = form.querySelector<HTMLInputElement>('input[value="all"]')!;
  let busy = false;
  const update = () => {
    const missing = form.querySelector<HTMLElement>("[data-first-missing]");
    if (missing) missing.hidden = all.checked;
    form.querySelector<HTMLElement>("[data-first-all]")!.hidden = !all.checked;
    button.disabled = busy || (!linked && !all.checked) || !form.querySelector("[data-first-allow]:checked:enabled");
  };
  form.onchange = update;
  form.querySelector("details")?.addEventListener("toggle", event => {
    const more = event.currentTarget as HTMLDetailsElement;
    if (!more.open && more.querySelector("[data-first-allow]:checked")) more.open = true;
  });
  form.onsubmit = async event => {
    event.preventDefault();
    update();
    if (button.disabled) return;
    const sources = toolChoices(form, scope, all.checked ? "all" : "linked_projects", "first");
    busy = true;
    form.inert = true;
    update();
    try {
      const result = await sessionsApi.scopeSet({ sources });
      if (form.isConnected) saved(result);
    } catch (error) {
      molisWorkRequest.show(form.querySelector("[data-first-error]")!, error, uiText.text("workbench.sessions.scope-save-failed"));
    } finally { busy = false; form.inert = false; update(); }
  };
}
