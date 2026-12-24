import { enablePlugin, runBusy } from "../browser-utils.js";
import { COVER_WORDS, watchCover } from "../plugin-frame/card-cover.js";

export function bindEnable(space: string, id: string) {
  const button = document.querySelector<HTMLButtonElement>("[data-side-enable-confirm]")!,
    problem = document.querySelector<HTMLButtonElement>("[data-side-enable-error]")!;
  // The window around lies over this one: what is turned on here is what this page says, never a toast with a plugin's words over it.
  const refused = watchCover(document, () => document.querySelectorAll("[data-side-view-root] > p:not([hidden]), [data-side-enable-confirm]"), { fresh: true });
  button.addEventListener("click", async () => {
    const reason = refused();
    problem.hidden = reason === null;
    if (reason) { problem.textContent = globalThis.t.text(COVER_WORDS[reason]); return; }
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
