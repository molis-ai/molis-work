export type OpenAutomation = (project: string, trigger: HTMLElement) => void;
declare global {
  var molisWorkOpenAutomation: OpenAutomation | undefined;
}
const projectOf = (trigger: HTMLElement) => trigger.dataset.automationOpen || document.body.dataset.projectId;
function open(trigger: HTMLElement) {
  const project = projectOf(trigger);
  if (!project || project === "personal" || trigger.getAttribute("aria-busy") === "true") return;
  const problem = document.querySelector<HTMLElement>("[data-automation-load-error]");
  if (problem) problem.hidden = true;
  if (globalThis.molisWorkOpenAutomation) {
    globalThis.molisWorkOpenAutomation(project, trigger);
    return;
  }
  trigger.setAttribute("aria-busy", "true");
  const current = () => trigger.isConnected && !trigger.hidden && projectOf(trigger) === project;
  void globalThis
    .molisWorkLoadCapabilities()
    .then(() => {
      if (current()) globalThis.molisWorkOpenAutomation!(project, trigger);
    })
    .catch(() => {
      if (problem && current()) {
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
  open(button);
});
document.addEventListener("molis:automation-suggestions-open", (event) =>
  open((event as CustomEvent<{ trigger: HTMLElement }>).detail.trigger),
);
