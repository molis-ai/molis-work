export type OpenAutomation = (project: string, trigger: HTMLElement) => void;
declare global {
  var molisWorkOpenAutomation: OpenAutomation | undefined;
}
function open(project: string | undefined, trigger: HTMLElement) {
  if (!project || project === "personal" || trigger.getAttribute("aria-busy") === "true") return;
  const problem = document.querySelector<HTMLElement>("[data-automation-load-error]");
  if (problem) problem.hidden = true;
  if (globalThis.molisWorkOpenAutomation) {
    globalThis.molisWorkOpenAutomation(project, trigger);
    return;
  }
  trigger.setAttribute("aria-busy", "true");
  void globalThis
    .molisWorkLoadCapabilities()
    .then(() => {
      if (trigger.isConnected) globalThis.molisWorkOpenAutomation!(project, trigger);
    })
    .catch(() => {
      if (problem) {
        problem.hidden = false;
        problem.textContent = globalThis.t.text("workbench.automation.load-error");
      }
    })
    .finally(() => trigger.removeAttribute("aria-busy"));
}
document.addEventListener("click", (event) => {
  const button = (event.target as Element).closest?.<HTMLElement>("[data-automation-open]");
  if (!button) return;
  event.preventDefault();
  open(button.dataset.automationOpen || document.body.dataset.projectId, button);
});
document.addEventListener("molis:automation-suggestions-open", (event) =>
  open(document.body.dataset.projectId, (event as CustomEvent<{ trigger: HTMLElement }>).detail.trigger),
);
