import type { ModelPrice, ModelPriceChoice } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type {
  ObservationKnownSum,
  ObservationModelSummary,
  ObservationSettingsView,
  ObservationSummary,
  ObservationSummaryGroup,
  ObservationSummaryInput,
} from "@molis-ai/molis-work-contracts/services/observation";
import { activeUiIntlLocale, addLocalDays, dateArg, escapeHtml, listArg, localDate, numberArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { runBusy } from "../../browser-utils.js";
import { invalidateUsage, watchUsage } from "../../work-records/usage-consent.js";
import { priceOf } from "../models/entry.js";

export const { text } = globalThis.t;
export const esc = escapeHtml;
export const count = (value: number) => numberArg(value, "decimal");
export const num = (value: number) => text("common.generated.formatted", { value: count(value) });
export const dayName = (date: string) => text("common.generated.formatted", { value: dateArg(date, "month-day") });
export const missing = () => text("workbench.settings-usage.not-returned");
export const list = (items: string[]) => text("common.generated.formatted", { value: listArg(items) });

export type Period = "month" | "week" | "quarter";
export type Detail = "model" | "project" | "plugin";
export type Activity = "plugin" | "action" | "skill" | "role" | "prompt" | "mcp";
export type Split = Detail | Activity | "day";
export type Names = Partial<Record<Activity | "project", readonly (readonly [string, string])[]>>;
export interface UsageState {
  period: Period;
  project: string;
  projects: readonly string[];
  detail: Detail;
  activity: Activity;
  names: Names;
  prices: readonly ModelPriceChoice[];
  window: ReturnType<typeof usageWindow>;
  summaries: Map<Split, ObservationSummary>;
}

export const ALL = "*";

/** Local calendar boundaries. Keep the same upper bound for every breakdown, including across a DST change. */
export function usageWindow(period: Period, project: string, now = new Date()) {
  const today = localDate(now);
  const first = new Date(now);
  first.setHours(0, 0, 0, 0);
  if (period === "month") first.setDate(1);
  else first.setDate(first.getDate() - (period === "week" ? (first.getDay() + 6) % 7 : 89));
  const days: string[] = [];
  for (let day = localDate(first); day <= today; day = addLocalDays(day, 1)) days.push(day);
  const filter: ObservationSummaryInput = {
    use: "statistics",
    since: first.toISOString(),
    until: now.toISOString(),
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(project === ALL ? { all_projects: true } : { project_id: project || null }),
  };
  return { days, filter };
}

export function label(names: Names, by: Activity | "project", key: string): string {
  if (by === "project" && key === "personal") return text("workbench.settings-navigation.personal-space");
  if (!key) return by === "project" ? text("workbench.settings-usage.home") : text("workbench.settings-usage.other");
  const values = names[by]?.filter(([id]) => id === key) ?? [];
  const name = values[0]?.[1];
  return name && values.every((row) => row[1] === name) ? name : key;
}

/** Currency stays visible, even when several currencies share a symbol. Don't round tiny nonzero costs down to zero. */
export function money(currency: string, amount: number): string {
  const magnitude = Math.abs(amount);
  const digits = magnitude && magnitude < 0.01 ? Math.min(18, 2 - Math.floor(Math.log10(magnitude))) : 2;
  const options: Intl.NumberFormatOptions = { minimumFractionDigits: 2, maximumFractionDigits: digits };
  if (magnitude && magnitude < 1e-17) options.notation = "scientific";
  return text("workbench.settings-usage.amount", { currency, value: new Intl.NumberFormat(activeUiIntlLocale(), options).format(amount) });
}
export const amounts = (rows: readonly { currency: string; amount: number }[]) => list(rows.map((row) => money(row.currency, row.amount)));
export const estimated = (value: string) => text("workbench.settings-usage.estimate", { value });
export const low = (value: string) => (value ? `<small>${esc(value)}</small>` : "");
const incomplete = (n: number) => (n ? low(text("workbench.settings-usage.missing-count", { count: count(n) })) : "");

export function quantity(sum: ObservationKnownSum): string {
  if (sum.reported + sum.estimated === 0) return esc(missing());
  const value = num(sum.known);
  return esc(sum.estimated ? estimated(value) : value) + incomplete(sum.unknown);
}

export function hitRate({ tokens }: ObservationModelSummary): string {
  const { matched_read: hits, matched_prompt: total } = tokens;
  if (!total.known) return esc(total.unknown ? missing() : "—");
  const percent = text("common.generated.formatted", { value: numberArg(hits.known / total.known, "percent") });
  return esc(total.estimated || hits.estimated ? estimated(percent) : percent) + incomplete(total.unknown);
}

export function cost({ cost }: ObservationModelSummary): string {
  const result = cost.by_currency.map((row) => {
    const amount = money(row.currency, row.amount);
    return row.estimated ? estimated(amount) : amount;
  });
  if (cost.local) result.push(text("workbench.settings-usage.local-free"));
  return (result.length ? esc(list(result)) : "—") + (cost.unknown ? low(text("workbench.settings-usage.unknown-cost", { count: count(cost.unknown) })) : "");
}

export function savings({ cache_saving: savings }: ObservationModelSummary): string {
  return (
    (savings.by_currency.length ? esc(amounts(savings.by_currency)) : "—") +
    (savings.unpriced ? low(text("workbench.settings-usage.unknown-saving", { count: count(savings.unpriced) })) : "")
  );
}

export const readPrices = (signal?: AbortSignal) =>
  molisWorkRequest<ModelPriceChoice[]>("/api/settings/models?prices=1", {
    signal,
    fallback: text("workbench.settings-usage.unavailable"),
  });

/** Lives in the usage module, never the shared settings stylesheet. */
const USAGE_STYLES = `
.usage-page { min-width:0; container:usage / inline-size; font-variant-numeric:tabular-nums; }
.usage-line, .usage-plot figcaption, .usage-popular li { display:flex; align-items:center; justify-content:space-between; gap:10px 18px; }
.usage-page :where([data-usage-body], .usage-editor) :is(p, h2) { margin:0; }
.usage-page .usage-note, .usage-page small, .usage-page .usage-rate, .usage-page .usage-plot, .usage-page dt { font-size:12px; color:var(--muted); line-height:1.65; font-weight:400; }
.usage-page small { display:block; }
.usage-page .usage-note { margin:6px 0; }
.usage-page [data-usage-body] { margin-top:24px; }
.usage-page h2 { font-size:16px; font-weight:var(--weight-title,600); }
.usage-page .settings-segmented, .usage-line { flex-wrap:wrap; max-width:100%; }
.usage-filter { margin-bottom:18px; }
.usage-filter .mw-select { max-width:min(100%, 20em); width:auto; }
.usage-metrics { display:flex; align-items:baseline; gap:16px 42px; flex-wrap:wrap; margin:0 0 10px; }
.usage-metrics dd { margin:3px 0 0; color:var(--ink); font-size:clamp(22px,4.2cqi,32px); font-weight:var(--weight-title,600); line-height:1.25; letter-spacing:-.02em; overflow-wrap:anywhere; }
.usage-page .usage-plot { margin:20px 0; }
.usage-plot figcaption { flex-wrap:wrap; min-height:22px; color:var(--ink-soft); }
.usage-plot output { color:var(--ink); }
.usage-scroll { max-width:100%; overflow-x:auto; overscroll-behavior-inline:contain; }
.usage-days { display:flex; gap:clamp(1px,.25cqi,4px); height:104px; padding:5px 2px; border-bottom:1px solid var(--line); }
.usage-days button { flex:1 1 auto; min-width:6px; padding:0; border:0; background:transparent; display:flex; align-items:end; justify-content:center; cursor:pointer; }
.usage-days i { width:100%; max-width:56px; background:var(--accent); border-radius:4px 4px 1px 1px; opacity:.68; }
.usage-days button:is(:hover,:focus-visible) i { opacity:1; }
.usage-days button:focus-visible { outline:2px solid var(--accent); outline-offset:-1px; }
.usage-page [data-usage-body] section { margin-top:24px; min-width:0; }
.usage-page table { margin-top:10px; border-collapse:collapse; width:100%; font-size:13px; }
.usage-page :is(th,td) { padding:12px 10px; border-bottom:1px solid var(--line); text-align:right; vertical-align:top; white-space:nowrap; }
.usage-page th { font-weight:500; }
.usage-page thead th { color:var(--muted); font-size:12px; }
.usage-page th:first-child { padding-left:0; text-align:left; overflow-wrap:anywhere; min-width:8em; max-width:18em; white-space:normal; }
.usage-page :is(th,td):last-child { padding-right:0; }
.usage-page td:last-child { min-width:8em; white-space:normal; overflow-wrap:anywhere; }
.usage-page aside { margin-top:16px; padding:12px 14px; background:var(--nav-bg); border-radius:10px; font-size:13px; }
.usage-popular ul { list-style:none; padding:0; margin:10px 0 0; }
.usage-popular li { padding:12px 0; border-bottom:1px solid var(--line); overflow-wrap:anywhere; }
.usage-popular li strong { font-weight:500; white-space:nowrap; }
.usage-editor.mw-dialog { width:min(380px,calc(100vw - 32px)); max-height:calc(100dvh - 36px); overflow-y:auto; padding:20px; }
.usage-editor form, .usage-editor [data-price-fields] { display:grid; gap:12px; }
.usage-editor .model-row-flag { display:flex; align-items:center; white-space:normal; gap:8px; justify-content:space-between; color:var(--ink); font-size:13px; }
.usage-editor .model-row-flag :is(input,select) { width:108px; flex-shrink:0; }
.usage-editor footer { display:flex; justify-content:flex-end; gap:8px; }
.usage-editor h2 { overflow-wrap:anywhere; }
.usage-editor [role=alert]:empty { display:none; }
.usage-page [role=alert] { color:var(--red); }
@container usage (max-width:520px) {
  .usage-metrics { gap:12px 22px; }
  .usage-page .settings-segmented > button { min-width:0; white-space:normal; overflow-wrap:anywhere; }
  .usage-line { align-items:flex-start; }
}
`;

function addUsageStyles() {
  if (document.querySelector("style[data-usage-styles]")) return;
  const style = document.createElement("style");
  style.dataset.usageStyles = "";
  style.textContent = USAGE_STYLES;
  document.head.append(style);
}

/** Each currency gets its own scale. A day with no priced request has no bar, a known zero has a baseline mark. */
function dailyCosts(summary: ObservationSummary, days: string[]): string {
  const byDay = new Map(summary.groups.map((row) => [row.key, row.model]));
  return summary.totals.model.cost.by_currency
    .map(({ currency }) => {
      const series = days.map((day) => {
        const model = byDay.get(day);
        const amount = model?.cost.by_currency.find((row) => row.currency === currency);
        const note = amount ? money(currency, amount.amount) : text("workbench.settings-usage.no-amount");
        const detail = model?.cost.unknown ? text("workbench.settings-usage.unknown-cost", { count: count(model.cost.unknown) }) : "";
        return { day, amount, label: [dayName(day), amount?.estimated ? estimated(note) : note, detail].filter(Boolean).join(" · ") };
      });
      const max = Math.max(...series.map((point) => point.amount?.amount ?? 0));
      const peak = text("workbench.settings-usage.daily", { amount: money(currency, max) });
      return `<figure class="usage-plot">
      <figcaption><span>${esc(peak)}</span><output></output></figcaption>
      <div class="usage-scroll">
      <div class="usage-days" role="group" aria-label="${esc(peak)}">
      ${series
        .map(({ day, amount, label }) => {
          const height = amount && max > 0 ? Math.max(2, (amount.amount / max) * 100) : 2;
          return `<button type="button" data-usage-day="${esc(currency + "/" + day)}" tabindex="${day === days.at(-1) ? 0 : -1}" aria-label="${esc(label)}">${amount ? `<i style="height:${height}%"></i>` : ""}</button>`;
        })
        .join("")}</div>
      <div class="usage-line"><span>${esc(dayName(days[0]!))}</span><span>${esc(dayName(days.at(-1)!))}</span></div></div>
    </figure>`;
    })
    .join("");
}

function bindDays(root: HTMLElement): void {
  const show = (event: Event) => {
    const bar = (event.target as Element).closest("[data-usage-day]");
    if (bar) bar.closest("figure")!.querySelector("output")!.textContent = bar.getAttribute("aria-label");
  };
  for (const type of ["pointerover", "focusin", "click"]) root.addEventListener(type, show);
  root.addEventListener("keydown", (event) => {
    const bar = (event.target as Element).closest<HTMLButtonElement>("[data-usage-day]");
    if (!bar) return;
    const next =
      event.key === "ArrowRight"
        ? bar.nextElementSibling
        : event.key === "ArrowLeft"
          ? bar.previousElementSibling
          : event.key === "Home"
            ? bar.parentElement?.firstElementChild
            : event.key === "End"
              ? bar.parentElement?.lastElementChild
              : null;
    if (!(next instanceof HTMLButtonElement)) return;
    event.preventDefault();
    bar.parentElement?.querySelector("button[tabindex='0']")?.setAttribute("tabindex", "-1");
    next.tabIndex = 0;
    next.focus();
  });
}

function samePrice(saved: ModelPrice | undefined, sent: ModelPrice): boolean {
  return (
    !!saved &&
    saved.currency === sent.currency &&
    saved.input === sent.input &&
    saved.output === sent.output &&
    saved.cache_read === sent.cache_read &&
    saved.cache_write === sent.cache_write
  );
}

function priceEditor(root: HTMLElement, refresh: () => void) {
  const dialog = root.querySelector<HTMLDialogElement>(".usage-editor")!;
  const form = dialog.querySelector("form")!;
  const error = dialog.querySelector<HTMLElement>("[data-usage-price-error]")!;
  const save = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const cancel = dialog.querySelector<HTMLButtonElement>("[data-usage-cancel]")!;
  let editing: ModelPriceChoice | undefined;
  let busy = false;
  const close = () => {
    editing = undefined;
    if (dialog.open) dialog.close();
    form.reset();
    dialog.querySelector("h2")!.textContent = "";
    error.replaceChildren();
  };
  const open = (choice: ModelPriceChoice, anchor: HTMLElement) => {
    if (busy || choice.price || choice.local) return;
    editing = choice;
    dialog.querySelector("h2")!.textContent = choice.model_id + " · " + choice.provider_name;
    dialog.removeAttribute("style");
    dialog.showModal();
    const rect = anchor.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = dialog;
    const above = rect.top - height - 8;
    if (above >= 16 || rect.bottom + height + 24 <= innerHeight) {
      dialog.style.margin = "0";
      dialog.style.left = `${Math.max(16, Math.min(rect.right - width, innerWidth - width - 16))}px`;
      dialog.style.top = `${above >= 16 ? above : rect.bottom + 8}px`;
    }
    dialog.querySelector<HTMLInputElement>("input")!.focus();
  };
  cancel.addEventListener("click", close);
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (!busy) close();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!editing || busy) return;
    const { price, invalid } = priceOf(form, true);
    if (!price) {
      error.textContent = text("workbench.model-provider-setup.error.model-price");
      invalid?.focus();
      return;
    }
    const target = editing;
    const { provider_id, model_id, protocol, updated_at } = target;
    const inputs = [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select"), cancel];
    busy = true;
    inputs.forEach((field) => { field.disabled = true; });
    error.replaceChildren();
    try {
      await runBusy(save, async () => {
        try {
          await molisWorkRequest("/api/settings/models/" + encodeURIComponent(provider_id) + "/price", {
            body: { model_id, protocol, updated_at, price },
            fallback: text("workbench.settings-usage.save-failed"),
          });
        } catch (failure) {
          if (editing !== target) return;
          const rows = await readPrices().catch(() => []);
          const saved = rows.find((row) => row.provider_id === provider_id && row.model_id === model_id && row.protocol === protocol);
          if (!samePrice(saved?.price, price)) throw failure;
        }
        if (editing !== target) return;
        close();
        refresh();
      });
    } catch (failure) {
      if (editing === target) molisWorkRequest.show(error, failure, text("workbench.settings-usage.save-failed"));
    } finally {
      busy = false;
      inputs.forEach((field) => { field.disabled = false; });
    }
  });
  return { open, close };
}

function choices<K extends string>(field: string, name: string, labels: Record<K, string>, current: K): string {
  return `<div class="mw-toggle-group settings-segmented" role="group" aria-label="${esc(name)}">${(Object.keys(labels) as K[]).map((value) => `<button type="button" data-usage-${field}="${value}" aria-pressed="${value === current}">${esc(labels[value])}</button>`).join("")}</div>`;
}

function filters(state: UsageState) {
  const periods: Record<Period, string> = {
    month: text("workbench.settings-usage.month"),
    week: text("workbench.settings-usage.week"),
    quarter: text("workbench.settings-usage.quarter"),
  };
  const live = new Set(state.projects);
  const ordered = (state.names.project ?? []).map(([id]) => id).filter((id) => live.delete(id));
  const spaces = [ALL, ...ordered, ...live, ""];
  return `<div class="usage-line usage-filter">
    ${choices("period", text("workbench.settings-usage.period"), periods, state.period)}
    <select class="mw-select" data-usage-space aria-label="${esc(text("workbench.settings-usage.where"))}">
      ${spaces.includes(state.project) ? "" : `<option disabled selected>${esc(text("workbench.settings-usage.where"))}</option>`}
      ${spaces.map((id) => `<option value="${esc(id)}"${state.project === id ? " selected" : ""}>${esc(id === ALL ? text("workbench.settings-usage.all") : label(state.names, "project", id))}</option>`).join("")}
    </select></div>`;
}

function overview(summary: ObservationSummary): string {
  const { model, work } = summary.totals;
  const estimates = model.cost.by_currency.filter((row) => row.estimated).map((row) => ({ currency: row.currency, amount: row.estimated_amount }));
  const metric = (title: string, value: string) => `<div><dt>${esc(title)}</dt><dd>${value}</dd></div>`;
  const counts = text("workbench.settings-usage.requests", {
    agent: count(model.requests - model.inference),
    single: count(model.inference),
    retry: count(model.kinds.retry),
    fallback: count(model.kinds.fallback),
    done: count(work.completed),
  });
  const note = estimates.length
    ? text("workbench.settings-usage.estimated-part", { amount: amounts(estimates) })
    : model.cost.by_currency.length
      ? text("workbench.settings-usage.reported")
      : "";
  return `<dl class="usage-metrics">${metric(text("workbench.settings-usage.cost"), cost(model))}${metric(text("workbench.settings-usage.saving"), savings(model))}${metric(text("workbench.settings-usage.read-rate"), hitRate(model))}</dl>
    ${note ? `<p class="usage-note">${esc(note)}</p>` : ""}
    <p class="usage-note">${esc(counts)}</p>
    ${model.model_unknown ? low(text("workbench.settings-usage.no-model", { count: count(model.model_unknown) })) : ""}`;
}

function modelRow({ key, model }: ObservationSummaryGroup, state: UsageState): string[] {
  const slash = key.indexOf("/");
  const matches = state.prices.filter((item) => item.protocol === key.slice(0, slash) && item.model_id === key.slice(slash + 1));
  const choice = matches.length === 1 ? matches[0] : undefined;
  const provider = choice?.provider_name ?? (matches.length ? text("workbench.settings-usage.several") : key.slice(0, slash));
  const edit =
    choice && !choice.local && !choice.price
      ? `<button type="button" class="mw-btn mw-btn--link" data-usage-price="${state.prices.indexOf(choice)}">${esc(text("workbench.settings-usage.set-price"))}</button>`
      : "";
  const { tokens } = model;
  return [
    esc(key.slice(slash + 1)) + low(provider),
    num(model.requests),
    quantity(tokens.prompt),
    quantity(tokens.ordinary),
    quantity(tokens.cache_read) + (tokens.matched_prompt.known ? `<div class="usage-rate">${hitRate(model)}</div>` : ""),
    quantity(tokens.cache_write),
    quantity(tokens.output),
    cost(model) + edit,
  ];
}

const omitted = (summary: ObservationSummary) =>
  summary.groups_omitted ? low(text("workbench.settings-usage.omitted", { count: count(summary.groups_omitted) })) : "";
const loading = () => `<p class="mw-loading" role="status">${esc(text("workbench.settings-usage.loading"))}</p>`;
const off = () => `<p class="usage-note">${esc(text("workbench.settings-usage.off"))}</p>`;

function details(state: UsageState): string {
  const labels: Record<Detail, string> = {
    model: text("workbench.settings-usage.by-model"),
    project: text("workbench.settings-usage.by-project"),
    plugin: text("workbench.settings-usage.by-plugin"),
  };
  const by = state.detail;
  const controls = choices("detail", text("workbench.settings-usage.details"), labels, by);
  const summary = state.summaries.get(by);
  if (!summary) return controls + loading();
  const headers =
    by === "model"
      ? [
          text("workbench.settings-usage.model"),
          text("workbench.settings-usage.calls"),
          text("workbench.settings-usage.prompt"),
          text("workbench.settings-usage.ordinary"),
          text("workbench.settings-usage.read"),
          text("workbench.settings-usage.write"),
          text("workbench.model-price.output"),
          text("workbench.settings-usage.cost"),
        ]
      : [
          by === "project" ? text("workbench.settings-usage.where") : text("workbench.settings-usage.plugins"),
          text("workbench.settings-usage.calls"),
          text("workbench.settings-usage.cost"),
          text("workbench.settings-usage.saving"),
        ];
  const rows = summary.groups
    .filter((group) => group.model.requests)
    .sort((a, b) => b.model.requests - a.model.requests)
    .map((group) =>
      by === "model" ? modelRow(group, state) : [esc(label(state.names, by, group.key)), num(group.model.requests), cost(group.model), savings(group.model)],
    );
  return `<section>${controls}<div class="usage-scroll" tabindex="0" role="region" aria-label="${esc(labels[by])}">
    <table><thead><tr>${headers.map((item) => `<th scope="col">${esc(item)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map(([name, ...cells]) => `<tr><th scope="row">${name}</th>${cells.map((value) => `<td>${value}</td>`).join("")}</tr>`).join("")}</tbody></table>
    </div>${omitted(summary)}
    <p class="usage-note">${esc(text("workbench.settings-usage.explain"))} <a href="/settings/models">${esc(text("workbench.settings-usage.model-settings"))}</a></p>
    </section>`;
}

function times(row: ObservationSummaryGroup, by: Activity) {
  switch (by) {
    case "role":
    case "prompt":
      return row.starts ?? 0;
    case "skill":
      return row.skills.effective;
    default:
      return row.actions.calls;
  }
}

function popular(state: UsageState): string {
  const labels: Record<Activity, string> = {
    plugin: text("workbench.settings-usage.plugins"),
    action: text("workbench.settings-usage.actions"),
    skill: text("workbench.settings-usage.skills"),
    role: text("workbench.settings-usage.roles"),
    prompt: text("workbench.settings-usage.prompts"),
    mcp: text("workbench.settings-usage.mcp"),
  };
  const by = state.activity;
  const summary = state.summaries.get(by);
  const title = text("workbench.settings-usage.frequent");
  const head = `<div class="usage-line"><h2>${esc(title)}</h2>${choices("activity", title, labels, by)}</div>`;
  if (!summary) return head + loading();
  const rows = summary.groups.filter((row) => row.key && times(row, by)).sort((a, b) => times(b, by) - times(a, by));
  const items = rows
    .map((row) => {
      const source = by === "action" && row.provider_id ? label(state.names, "plugin", row.provider_id) : "";
      return `<li><span>${esc(label(state.names, by, row.key))}${low(source)}</span><strong>${esc(text("workbench.settings-usage.times", { count: count(times(row, by)) }))}</strong></li>`;
    })
    .join("");
  return `<section class="usage-popular">${head}${items ? `<ul>${items}</ul>` : low(text("workbench.settings-usage.no-activity"))}${omitted(summary)}</section>`;
}

function gaps({ gaps, recording }: ObservationSummary): string {
  const notices: string[] = [];
  if (recording.state === "paused") notices.push(text("workbench.settings-usage.paused"));
  if (recording.state === "catching_up") notices.push(text("workbench.settings-work-records.catchup-body"));
  if (gaps.length) notices.push(text("workbench.settings-usage.gaps"));
  if (recording.complete_since && gaps.some((gap) => gap.state === "expired")) {
    notices.push(text("workbench.settings-usage.since", { when: dateArg(recording.complete_since, "datetime") }));
  }
  return notices.length
    ? `<aside>${notices.map((note) => `<p>${esc(note)}</p>`).join("")}<a href="/settings/work-records">${esc(text("workbench.settings-sections.work-records"))}</a></aside>`
    : "";
}

function renderUsage(state: UsageState): string {
  const summary = state.summaries.get("model");
  if (!summary) return filters(state) + loading();
  const daily = state.summaries.get("day");
  const report = summary.totals.model.requests
    ? overview(summary) + (daily ? dailyCosts(daily, state.window.days) : "") + details(state)
    : `<p class="usage-note">${esc(text("workbench.settings-usage.no-calls"))}</p>`;
  return filters(state) + report + gaps(summary) + popular(state);
}

const mounted = new WeakMap<HTMLElement, () => void>();
const readSettings = (signal: AbortSignal) =>
  molisWorkRequest<ObservationSettingsView>("/api/observation/settings", {
    body: {},
    readOnly: true,
    signal,
    fallback: text("workbench.settings-usage.unavailable"),
  });

interface UsageCtx {
  root: HTMLElement;
  body: HTMLElement;
  toggle: HTMLInputElement;
  state: UsageState;
  editor: ReturnType<typeof priceEditor>;
  active?: AbortController;
  reading?: AbortController;
  writing: boolean;
}

const usageCurrent = (ctx: UsageCtx, run: AbortController) =>
  ctx.root.isConnected && !run.signal.aborted && Boolean(ctx.active) && ctx.reading === run;

const usageSameScope = (ctx: UsageCtx, snapshot: ObservationSettingsView) =>
  snapshot.uses.statistics === ctx.toggle.checked &&
  snapshot.statistics_projects.length === ctx.state.projects.length &&
  snapshot.statistics_projects.every((id, i) => ctx.state.projects[i] === id);

function clearUsage(ctx: UsageCtx) {
  ctx.reading?.abort();
  ctx.reading = undefined;
  ctx.editor.close();
  ctx.state.summaries.clear();
  ctx.state.prices = [];
  ctx.body.replaceChildren();
}

function failUsage(ctx: UsageCtx, reason: unknown) {
  clearUsage(ctx);
  ctx.body.innerHTML = `<p role="alert"></p><button class="mw-btn" type="button" data-usage-retry>${esc(text("common.control.retry"))}</button>`;
  molisWorkRequest.show(ctx.body.querySelector("p")!, reason, text("workbench.settings-usage.unavailable"));
}

function drawUsage(ctx: UsageCtx) {
  const focus = document.activeElement;
  const held = focus && ctx.body.contains(focus) ? [...focus.attributes].find((a) => a.name.startsWith("data-usage-")) : undefined;
  ctx.body.innerHTML = renderUsage(ctx.state);
  if (held) ctx.body.querySelector<HTMLElement>(`[${held.name}="${CSS.escape(held.value)}"]`)?.focus({ preventScroll: true });
}

async function displayUsage(ctx: UsageCtx) {
  ctx.reading?.abort();
  const run = (ctx.reading = new AbortController());
  const { state } = ctx;
  const missing = [...new Set<Split>(["model", state.detail, state.activity])].filter((by) => !state.summaries.has(by));
  const query = (group_by: Split) =>
    molisWorkRequest<ObservationSummary>("/api/observation/summary", {
      body: { ...state.window.filter, group_by },
      signal: run.signal,
      readOnly: true,
      fallback: text("workbench.settings-usage.unavailable"),
    });
  try {
    const first = !state.summaries.has("model");
    if (!first) {
      const checked = await readSettings(run.signal);
      if (!usageCurrent(ctx, run)) return;
      if (!usageSameScope(ctx, checked)) return void reloadUsage(ctx);
    }
    drawUsage(ctx);
    if (!missing.length) return;
    const [found, prices] = await Promise.all([
      Promise.all(missing.map(async (by) => [by, await query(by)] as const)),
      first ? readPrices(run.signal) : state.prices,
    ]);
    if (!usageCurrent(ctx, run)) return;
    const next = new Map([...state.summaries, ...found]);
    if (first && next.get("model")!.totals.model.cost.by_currency.length) next.set("day", await query("day"));
    if (!usageCurrent(ctx, run)) return;
    const check = await readSettings(run.signal);
    if (!usageCurrent(ctx, run)) return;
    if (!usageSameScope(ctx, check)) return void reloadUsage(ctx);
    state.prices = prices;
    state.summaries = next;
    drawUsage(ctx);
  } catch (error) {
    if (usageCurrent(ctx, run)) failUsage(ctx, error);
  }
}

async function reloadUsage(ctx: UsageCtx) {
  clearUsage(ctx);
  if (!ctx.active || ctx.writing) return;
  const run = (ctx.reading = new AbortController());
  ctx.body.innerHTML = loading();
  ctx.toggle.disabled = true;
  try {
    const view = await readSettings(run.signal);
    if (!usageCurrent(ctx, run)) return;
    ctx.toggle.checked = view.uses.statistics;
    ctx.toggle.disabled = false;
    ctx.state.projects = view.statistics_projects;
    if (!ctx.toggle.checked) {
      ctx.body.innerHTML = off();
      return;
    }
    if (ctx.state.project && ctx.state.project !== ALL && !ctx.state.projects.includes(ctx.state.project)) {
      ctx.body.innerHTML = filters(ctx.state) + `<p role="alert">${esc(text("workbench.observation.error.project-unavailable"))}</p>`;
      return;
    }
    ctx.state.window = usageWindow(ctx.state.period, ctx.state.project);
    void displayUsage(ctx);
  } catch (error) {
    if (usageCurrent(ctx, run)) failUsage(ctx, error);
  }
}

/** One visible settings view, one dated set of summaries. No counts survive permission changes or leaving the page. */
export function mount(root: HTMLElement): void {
  const existing = mounted.get(root);
  if (existing) return existing();
  addUsageStyles();
  const body = root.querySelector<HTMLElement>("[data-usage-body]")!;
  const toggle = root.querySelector<HTMLInputElement>("[data-usage-enabled]")!;
  const ctx: UsageCtx = {
    root,
    body,
    toggle,
    writing: false,
    editor: priceEditor(root, invalidateUsage),
    state: {
      period: "month",
      project: ALL,
      detail: "model",
      activity: "plugin",
      names: JSON.parse(root.dataset.usageNames!),
      projects: [],
      prices: [],
      window: usageWindow("month", ALL),
      summaries: new Map(),
    },
  };
  toggle.addEventListener("change", async () => {
    if (ctx.writing) return;
    const statistics = toggle.checked;
    ctx.writing = toggle.disabled = true;
    clearUsage(ctx);
    body.innerHTML = loading();
    try {
      await molisWorkRequest("/api/observation/settings/set", {
        body: { uses: { statistics } },
        fallback: text("workbench.settings-usage.save-failed"),
      });
    } catch (error) {
      window.molisToast?.(molisWorkRequest.text(error, text("workbench.settings-usage.save-failed")), { tone: "error" });
    } finally {
      ctx.writing = false;
      invalidateUsage();
    }
  });
  body.addEventListener("change", (event) => {
    const select = event.target as HTMLSelectElement;
    if (!select.matches("[data-usage-space]")) return;
    ctx.state.project = select.value;
    void reloadUsage(ctx);
  });
  body.addEventListener("click", (event) => {
    const button = (event.target as Element).closest("button");
    if (!button) return;
    const data = button.dataset;
    if (data.usageRetry !== undefined) return void reloadUsage(ctx);
    if (data.usagePrice !== undefined) {
      const choice = ctx.state.prices[Number(data.usagePrice)];
      if (choice) ctx.editor.open(choice, button);
    } else if (data.usagePeriod) {
      ctx.state.period = data.usagePeriod as Period;
      void reloadUsage(ctx);
    } else if (data.usageDetail || data.usageActivity) {
      if (data.usageDetail) ctx.state.detail = data.usageDetail as Detail;
      if (data.usageActivity) ctx.state.activity = data.usageActivity as Activity;
      void displayUsage(ctx);
    }
  });
  bindDays(body);
  const leave = () => {
    ctx.active?.abort();
    ctx.active = undefined;
    clearUsage(ctx);
    toggle.disabled = true;
  };
  const show = () => {
    if (ctx.active || document.hidden || !root.isConnected) return;
    ctx.active = new AbortController();
    const { signal } = ctx.active;
    const check = async () => {
      if (ctx.writing || toggle.disabled) return;
      const before = ctx.reading;
      try {
        const view = await readSettings(signal);
        if (!signal.aborted && before === ctx.reading && !usageSameScope(ctx, view)) void reloadUsage(ctx);
      } catch (error) {
        if (!signal.aborted && before === ctx.reading) failUsage(ctx, error);
      }
    };
    watchUsage(() => void reloadUsage(ctx), signal);
    window.addEventListener("focus", check, { signal });
    window.addEventListener("pagehide", leave, { signal });
    const tick = window.setInterval(check, 10_000);
    signal.addEventListener("abort", () => clearInterval(tick), { once: true });
    void reloadUsage(ctx);
  };
  let visible: AbortController | undefined;
  const visibility = () => {
    if (document.hidden || !root.isConnected || !root.getClientRects().length) leave();
    else show();
  };
  new IntersectionObserver((entries) => {
    if (!entries.at(-1)?.isIntersecting) {
      visible?.abort();
      visible = undefined;
      leave();
    } else {
      if (!visible) {
        visible = new AbortController();
        document.addEventListener("visibilitychange", visibility, { signal: visible.signal });
        window.addEventListener("pageshow", visibility, { signal: visible.signal });
      }
      visibility();
    }
  }).observe(root);
  mounted.set(root, visibility);
}
