import { icon, renderMenuItem } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The tools at the right end of the bar, as many as there is room for (docs/design/whole-product): the rest are behind the last one,
 * by name; on a phone all of them are. Which are offered, and which blocks they open, is side-panel.ts's.
 */
export function createBarTools() {
  const tools = document.querySelector<HTMLElement>("[data-side-tools]"),
    more = tools?.querySelector<HTMLElement>("[data-side-more]");
  if (!tools || !more) return;
  const phone = matchMedia("(max-width: 760px)");
  const menu = document.createElement("div");
  menu.className = "mw-menu side-tools-menu";
  menu.setAttribute("popover", "auto");
  menu.setAttribute("role", "menu");
  menu.ariaLabel = more.ariaLabel;
  document.body.append(menu);
  const offered = () => [...tools.querySelectorAll<HTMLElement>("[data-side-tool]:not([hidden])")];
  const fit = () => {
    const all = offered();
    for (const tool of all) tool.removeAttribute("data-tucked");
    const room = tools.clientWidth,
      each = (all[0]?.offsetWidth ?? 34) + 1;
    const n = phone.matches ? 0 : all.length * each <= room ? all.length : Math.max(0, Math.floor(room / each) - 1);
    all.forEach((tool, index) => tool.toggleAttribute("data-tucked", index >= n));
    const tucked = all.slice(n);
    more.toggleAttribute("hidden", !tucked.length);
    more.setAttribute("aria-pressed", String(tucked.some((tool) => tool.getAttribute("aria-pressed") === "true")));
    more.innerHTML = icon(phone.matches ? "panel" : "more");
  };
  more.addEventListener("click", () => {
    menu.replaceChildren();
    for (const tool of offered().filter((one) => one.hasAttribute("data-tucked"))) {
      menu.insertAdjacentHTML("beforeend", renderMenuItem({ label: tool.ariaLabel || "", checked: tool.getAttribute("aria-pressed") === "true" }));
      menu.lastElementChild!.addEventListener("click", () => {
        menu.hidePopover();
        tool.click();
      });
    }
    menu.showPopover();
    const at = more.getBoundingClientRect();
    menu.style.left = Math.max(10, Math.min(at.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 10)) + "px";
    menu.style.top = Math.max(10, at.top - menu.offsetHeight - 9) + "px";
    menu.querySelector<HTMLElement>("button")?.focus();
  });
  menu.addEventListener("toggle", (event) => more.setAttribute("aria-expanded", String(event.newState === "open")));
  menu.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    menu.hidePopover();
    more.focus({ preventScroll: true });
  });
  fit();
  new ResizeObserver(fit).observe(tools);
  new MutationObserver((records) => {
    if (records.some(({ target }) => target === tools || (target as HTMLElement).dataset.sideTool)) fit();
  }).observe(tools, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "aria-pressed"] });
}
