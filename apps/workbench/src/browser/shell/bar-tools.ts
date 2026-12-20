import { icon, renderMenuItem, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";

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
  menu.setAttribute("popover", "manual");
  menu.setAttribute("role", "menu");
  menu.ariaLabel = more.ariaLabel;
  document.body.append(menu);
  const closeMenu = (refocus?: boolean) => {
    if (!menu.matches(":popover-open")) return;
    menu.hidePopover();
    more.setAttribute("aria-expanded", "false");
    if (refocus) more.focus({ preventScroll: true });
  };
  // Manual, so pressing the overflow button again closes it rather than light-dismissing and reopening.
  ["pointerdown", "focusin"].forEach((type) =>
    document.addEventListener(type, (event) => {
      if (
        menu.matches(":popover-open") &&
        !menu.contains(event.target as Node) &&
        !more.contains(event.target as Node)
      )
        closeMenu(false);
    }),
  );
  const offered = () => [...tools.querySelectorAll<HTMLElement>("[data-side-tool]:not([hidden])")];
  const fit = () => {
    const all = offered();
    for (const tool of all) tool.removeAttribute("data-tucked");
    const { paddingLeft, paddingRight } = getComputedStyle(tools),
      room = tools.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight) + 1,
      each = (all[0]?.offsetWidth ?? 34) + 1;
    const n = phone.matches ? 0 : all.length * each <= room ? all.length : Math.max(0, Math.floor(room / each) - 1);
    all.forEach((tool, index) => tool.toggleAttribute("data-tucked", index >= n));
    const tucked = all.slice(n);
    more.toggleAttribute("hidden", !tucked.length);
    more.setAttribute("aria-pressed", String(tucked.some((tool) => tool.getAttribute("aria-pressed") === "true")));
    more.innerHTML = icon(phone.matches ? "panel" : "more");
  };
  more.addEventListener("click", () => {
    if (menu.matches(":popover-open")) {
      closeMenu(true);
      return;
    }
    menu.replaceChildren();
    for (const tool of offered().filter((one) => one.hasAttribute("data-tucked"))) {
      // The tool's own glyph; one whose block is open says so as its tool in the bar would.
      const glyph = tool.querySelector("use")?.getAttribute("href")?.replace("#icon-", "") as PluginIconName | undefined;
      const open = tool.getAttribute("aria-pressed") === "true";
      menu.insertAdjacentHTML("beforeend", renderMenuItem({ label: tool.ariaLabel || "", iconName: glyph }));
      const item = menu.lastElementChild!;
      item.role = "menuitemcheckbox";
      item.ariaChecked = String(open);
      item.addEventListener("click", () => {
        closeMenu(false);
        tool.click();
      });
    }
    menu.showPopover();
    more.setAttribute("aria-expanded", "true");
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
    closeMenu(true);
  });
  fit();
  // Tucking changes the row's own size, so a resize is answered in the next frame, never inside the round of observations.
  let fitting = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(fitting);
    fitting = requestAnimationFrame(fit);
  }).observe(tools);
  new MutationObserver((records) => {
    if (records.some(({ target }) => target === tools || (target as HTMLElement).dataset.sideTool)) fit();
  }).observe(tools, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "aria-pressed"] });
}
