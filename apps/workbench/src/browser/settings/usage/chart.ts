import type { ObservationSummary } from "@molis-ai/molis-work-contracts/services/observation";
import { count, dayName, esc, estimated, money, text } from "./common.js";

/** Each currency gets its own scale. A day with no priced request has no bar, a known zero has a baseline mark. */
export function dailyCosts(summary: ObservationSummary, days: string[]): string {
  const byDay = new Map(summary.groups.map(row => [row.key, row.model]));
  return summary.totals.model.cost.by_currency.map(({ currency }) => {
    const series = days.map(day => {
      const model = byDay.get(day);
      const amount = model?.cost.by_currency.find(row => row.currency === currency);
      const note = amount ? money(currency, amount.amount) : text("workbench.settings-usage.no-amount");
      const detail = model?.cost.unknown ? text("workbench.settings-usage.unknown-cost", { count: count(model.cost.unknown) }) : "";
      return { day, amount, label: [dayName(day), amount?.estimated ? estimated(note) : note, detail].filter(Boolean).join(" · ") };
    });
    const max = Math.max(...series.map(point => point.amount?.amount ?? 0));
    const peak = text("workbench.settings-usage.daily", { amount: money(currency, max) });
    return `<figure class="usage-plot">
      <figcaption><span>${esc(peak)}</span><output></output></figcaption>
      <div class="usage-scroll">
      <div class="usage-days" role="group" aria-label="${esc(peak)}">
      ${series.map(({ day, amount, label }) => {
        const height = amount && max > 0 ? Math.max(2, amount.amount / max * 100) : 2;
        return `<button type="button" data-usage-day="${esc(currency + "/" + day)}" tabindex="${day === days.at(-1) ? 0 : -1}" aria-label="${esc(label)}">${amount ? `<i style="height:${height}%"></i>` : ""}</button>`;
      }).join("")}</div>
      <div class="usage-line"><span>${esc(dayName(days[0]!))}</span><span>${esc(dayName(days.at(-1)!))}</span></div></div>
    </figure>`;
  }).join("");
}

export function bindDays(root: HTMLElement): void {
  const show = (event: Event) => {
    const bar = (event.target as Element).closest("[data-usage-day]");
    if (bar) bar.closest("figure")!.querySelector("output")!.textContent = bar.getAttribute("aria-label");
  };
  for (const type of ["pointerover", "focusin", "click"]) root.addEventListener(type, show);
  // A 90-day plot is one keyboard stop. Arrow keys move between the actual calendar days, including gaps.
  root.addEventListener("keydown", event => {
    const bar = (event.target as Element).closest<HTMLButtonElement>("[data-usage-day]");
    if (!bar) return;
    const next = event.key === "ArrowRight" ? bar.nextElementSibling : event.key === "ArrowLeft" ? bar.previousElementSibling
      : event.key === "Home" ? bar.parentElement?.firstElementChild : event.key === "End" ? bar.parentElement?.lastElementChild : null;
    if (!(next instanceof HTMLButtonElement)) return;
    event.preventDefault();
    bar.parentElement?.querySelector("button[tabindex='0']")?.setAttribute("tabindex", "-1");
    next.tabIndex = 0;
    next.focus();
  });
}
