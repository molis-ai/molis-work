import { mountReadingIndex, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Keep the same command node (including pending writes) when a split or a language change reduces the available space. */
function fitActions(bar: HTMLElement) {
  const inbox = bar.querySelector<HTMLButtonElement>("[data-feed-adapt-inbox]");
  const more = bar.querySelector<HTMLDetailsElement>("[data-feed-more]");
  const menu = more?.querySelector<HTMLElement>(".mw-menu");
  if (!inbox || !more || !menu) return;
  const fit = () => {
    if (!bar.clientWidth) return;
    const compact = bar.clientWidth < 480;
    if (compact === menu.contains(inbox)) return;
    const focused = inbox.matches(":focus");
    if (compact) {
      menu.prepend(inbox);
      inbox.className = "mw-menu__item";
      inbox.setAttribute("role", "menuitem");
    } else {
      more.parentElement!.prepend(inbox);
      inbox.className = "mw-btn mw-btn--secondary";
      inbox.removeAttribute("role");
      inbox.removeAttribute("tabindex");
    }
    if (focused) (compact && !more.open ? more.querySelector("summary") : inbox)?.focus({ preventScroll: true });
  };
  fit();
  const size = new ResizeObserver(fit);
  size.observe(bar);
  return () => size.disconnect();
}

/** The active article is the only one with a live outline. Its scroll owner is the slot, not the workbench. */
export function mountReaderNavigation(scroll: HTMLElement, article: HTMLElement) {
  const bar = article.querySelector<HTMLElement>(".feed-reader-bar")!;
  const disconnect = fitActions(bar);
  const headings = [...article.querySelectorAll<HTMLElement>(".feed-rich-content :is(h1,h2,h3,h4,h5,h6)")]
    .filter(node => node.textContent?.trim());
  if (!headings.length) return disconnect;
  const targets = [article.querySelector<HTMLElement>("h1")!, ...headings];
  const index = mountReadingIndex(scroll, {
    mode: "headings", label: uiText.text("feed.reader.sections"),
    go(at) {
      const target = targets[at]!;
      for (let parent = target.parentElement; parent && parent !== article; parent = parent.parentElement) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      }
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      if (at === 0) scroll.scrollTop = 0;
      else scroll.scrollTop += target.getBoundingClientRect().top - bar.getBoundingClientRect().bottom - 12;
    },
  });
  bar.querySelector("[data-feed-actions]")!.before(index.popup.parentElement!);
  const trigger = bar.querySelector(".mw-reading-index__toggle")!;
  trigger.setAttribute("title", uiText.text("feed.reader.sections"));
  index.update(targets.map(target => ({ target, title: target.textContent!.trim(), level: Number(target.tagName.slice(1)) })));
  return () => { index.destroy(); disconnect?.(); };
}
