import { runBusy } from "../busy.js";
import { enablePlugin } from "../enable-plugin.js";

export function bindEnable(space: string, id: string) {
  const button = document.querySelector<HTMLButtonElement>("[data-side-enable-confirm]")!,
    problem = document.querySelector<HTMLButtonElement>("[data-side-enable-error]")!;
  button.addEventListener("click", async () => {
    problem.hidden = true;
    try {
      await runBusy(button, () => enablePlugin(space, id));
      location.replace(location.pathname + location.search);
      button.disabled = true;
    } catch (error) {
      molisWorkRequest.show(problem, error, globalThis.t.text("workbench.plugin-membership.could-not-add-plugin"));
      problem.hidden = false;
    }
  });
  addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.defaultPrevented) parent.postMessage({ type: "molis:side-close" }, location.origin);
  });
}
