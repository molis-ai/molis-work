import { linkSource, sourcePreviews } from "@molis-ai/molis-work-plugin-sdk/ui";

export function wireWeekly(root: HTMLElement) {
  const all = (selector: string) => Array.from(root.querySelectorAll<HTMLElement>(selector));
  const side = root.querySelector("aside")!, back = side.querySelector("button")!;
  const panel = root.querySelector<HTMLElement>("[data-weekly-main]")!;
  const previews = sourcePreviews(root, { loading: root.dataset.loading!, open: root.dataset.open!,
    close: root.dataset.close!, failed: () => root.dataset.failed! });
  for (const link of all("[data-weekly-list]")) {
    const markers = all("button[data-quote]").filter(item => item.dataset.weeklyId === link.dataset.weeklyList);
    linkSource(link, markers.map(marker => ({ marker, text: [marker.previousElementSibling as HTMLElement] })));
  }
  const articles = all("[data-weekly-original]");
  const positions = new ResizeObserver(() => {
    panel.inert = !side.hidden && side.offsetLeft === panel.offsetLeft;
  });
  positions.observe(root);
  for (const item of all("[data-weekly-id]")) {
    const source = articles[Number(item.dataset.weeklyId)];
    const title = (source?.querySelector("h3") ?? root.querySelector("[data-unread]"))!.textContent!;
    const line = source?.querySelectorAll("p")[Number(item.dataset.quote ?? 0)];
    previews.bind(item, { title, read: () => !source || !line ? { problem: root.querySelector("[data-problem]")!.textContent! }
      : { excerpt: line.textContent!, open(returnTo) {
        for (const article of articles) article.hidden = article !== source;
        for (const p of all("article p")) p.toggleAttribute("data-mw-highlight", p === line);
        side.hidden = false;
        panel.inert = side.offsetLeft === panel.offsetLeft;
        back.focus({ preventScroll: true });
        line.scrollIntoView({ block: "nearest", behavior: "instant" });
        for (const task of all("[data-running]")) task.hidden = true;
        for (const result of all("[data-completed]")) result.hidden = false;
        back.onclick = () => { side.hidden = true; panel.inert = false; returnTo(); };
      } } });
  }
  root.addEventListener("keydown", event => {
    if (event.key === "Escape" && !side.hidden) { event.preventDefault(); back.click(); }
  });
}
