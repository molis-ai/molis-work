/**
 * What the project list carries instead: on the first press it fetches the program and opens the dialog from that button; from then on
 * the dialog's own listener answers the button. A fetch that fails says so under the button and leaves the next press to try again.
 */
export const CHOOSER_SEARCH_ASSET = "/assets/molis-work-chooser-search.js";
export function bindSearch() {
  document.addEventListener("click", (event) => {
    const trigger = (event.target as Element).closest?.<HTMLElement>(".chooser-personal-search[data-global-search-open]");
    if (!trigger || globalThis.__CHOOSER_SEARCH__) return;
    event.preventDefault();
    if (trigger.getAttribute("aria-busy") === "true") return;
    const error = document.querySelector<HTMLElement>("[data-chooser-search-error]");
    if (error) {
      error.hidden = true;
      error.textContent = "";
    }
    trigger.setAttribute("aria-busy", "true");
    const script = document.createElement("script");
    script.src = CHOOSER_SEARCH_ASSET;
    script.onload = () => {
      trigger.removeAttribute("aria-busy");
      globalThis.__CHOOSER_SEARCH__?.open(trigger);
    };
    script.onerror = () => {
      trigger.removeAttribute("aria-busy");
      script.remove();
      if (error) {
        error.textContent = globalThis.t.text("workbench.chooser.search-not-available-right-now-try-again-later");
        error.hidden = false;
      }
    };
    document.head.append(script);
  });
}
