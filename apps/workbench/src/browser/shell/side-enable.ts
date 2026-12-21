import { enablePlugin } from "../browser-utils.js";

export function bindEnable(space: string, id: string) {
  const button = document.querySelector<HTMLButtonElement>("[data-side-enable-confirm]")!,
    problem = document.querySelector<HTMLButtonElement>("[data-side-enable-error]")!;
  button.addEventListener("click", async () => {
    button.disabled = true;
    problem.hidden = true;
    try {
      await enablePlugin(space, id);
      location.replace(location.pathname + location.search);
    } catch (error) {
      molisWorkRequest.show(problem, error, globalThis.t.text("workbench.plugin-membership.could-not-add-plugin"));
      problem.hidden = false;
      button.disabled = false;
    }
  });
  addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented)
      parent.postMessage({ type: "molis:side-close" }, location.origin);
  });
}
