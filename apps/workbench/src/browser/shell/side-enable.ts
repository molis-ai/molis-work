import { enablePlugin, runBusy } from "../browser-utils.js";
import { covered, rect } from "../plugin-frame/card-cover.js";

export function bindEnable(space: string, id: string) {
  const button = document.querySelector<HTMLButtonElement>("[data-side-enable-confirm]")!,
    problem = document.querySelector<HTMLButtonElement>("[data-side-enable-error]")!;
  button.addEventListener("click", async () => {
    problem.hidden = true;
    // The window around lies over this one: what is turned on here is what this page says, never a toast with a plugin's words over it.
    for (const part of button.closest("main")!.querySelectorAll("p:not([hidden]), button"))
      if (covered(part, part, rect(part.getBoundingClientRect()), true)) {
        problem.textContent = globalThis.t.text("common.connection-need.show-whole-area-first");
        problem.hidden = false;
        return;
      }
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
    if (event.key === "Escape" && !event.defaultPrevented)
      parent.postMessage({ type: "molis:side-close" }, location.origin);
  });
}
