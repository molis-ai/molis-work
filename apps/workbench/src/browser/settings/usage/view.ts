import type { ObservationSummary, ObservationSummaryGroup } from "@molis-ai/molis-work-contracts/services/observation";
import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ALL, amounts, cost, count, esc, hitRate, label, low, num, quantity, savings, text,
  type Activity, type Detail, type Period, type UsageState } from "./common.js";
import { dailyCosts } from "./chart.js";

function choices<K extends string>(field: string, name: string, labels: Record<K, string>, current: K): string {
  return `<div class="mw-toggle-group settings-segmented" role="group" aria-label="${esc(name)}">${(Object.keys(labels) as K[]).map(value =>
    `<button type="button" data-usage-${field}="${value}" aria-pressed="${value === current}">${esc(labels[value])}</button>`).join("")}</div>`;
}

export function filters(state: UsageState) {
  const periods: Record<Period, string> = {
    month: text("workbench.settings-usage.month"), week: text("workbench.settings-usage.week"), quarter: text("workbench.settings-usage.quarter"),
  };
  const live = new Set(state.projects);
  const ordered = (state.names.project ?? []).map(([id]) => id).filter(id => live.delete(id));
  const spaces = [ALL, ...ordered, ...live, ""];
  return `<div class="usage-line usage-filter">
    ${choices("period", text("workbench.settings-usage.period"), periods, state.period)}
    <select class="mw-select" data-usage-space aria-label="${esc(text("workbench.settings-usage.where"))}">
      ${spaces.includes(state.project) ? "" : `<option disabled selected>${esc(text("workbench.settings-usage.where"))}</option>`}
      ${spaces.map(id => `<option value="${esc(id)}"${state.project === id ? " selected" : ""}>${esc(id === ALL ? text("workbench.settings-usage.all") : label(state.names, "project", id))}</option>`).join("")}
    </select></div>`;
}

function overview(summary: ObservationSummary): string {
  const { model, work } = summary.totals;
  const estimates = model.cost.by_currency.filter(row => row.estimated).map(row => ({ currency: row.currency, amount: row.estimated_amount }));
  const metric = (title: string, value: string) => `<div><dt>${esc(title)}</dt><dd>${value}</dd></div>`;
  const counts = text("workbench.settings-usage.requests", {
    agent: count(model.requests - model.inference), single: count(model.inference),
    retry: count(model.kinds.retry), fallback: count(model.kinds.fallback), done: count(work.completed),
  });
  const note = estimates.length ? text("workbench.settings-usage.estimated-part", { amount: amounts(estimates) })
    : model.cost.by_currency.length ? text("workbench.settings-usage.reported") : "";
  return `<dl class="usage-metrics">${metric(text("workbench.settings-usage.cost"), cost(model))}
    ${metric(text("workbench.settings-usage.saving"), savings(model))}${metric(text("workbench.settings-usage.read-rate"), hitRate(model))}</dl>
    ${note ? `<p class="usage-note">${esc(note)}</p>` : ""}
    <p class="usage-note">${esc(counts)}</p>
    ${model.model_unknown ? low(text("workbench.settings-usage.no-model", { count: count(model.model_unknown) })) : ""}`;
}

function modelRow({ key, model }: ObservationSummaryGroup, state: UsageState): string[] {
  const slash = key.indexOf("/");
  const matches = state.prices.filter(item => item.protocol === key.slice(0, slash) && item.model_id === key.slice(slash + 1));
  const choice = matches.length === 1 ? matches[0] : undefined;
  const provider = choice?.provider_name ?? (matches.length ? text("workbench.settings-usage.several") : key.slice(0, slash));
  const edit = choice && !choice.local && !choice.price
    ? `<button type="button" class="mw-btn mw-btn--link" data-usage-price="${state.prices.indexOf(choice)}">${esc(text("workbench.settings-usage.set-price"))}</button>` : "";
  const { tokens } = model;
  return [esc(key.slice(slash + 1)) + low(provider), num(model.requests), quantity(tokens.prompt), quantity(tokens.ordinary),
    quantity(tokens.cache_read) + (tokens.matched_prompt.known ? `<div class="usage-rate">${hitRate(model)}</div>` : ""),
    quantity(tokens.cache_write), quantity(tokens.output), cost(model) + edit];
}

function omitted(summary: ObservationSummary): string {
  return summary.groups_omitted ? low(text("workbench.settings-usage.omitted", { count: count(summary.groups_omitted) })) : "";
}

function details(state: UsageState): string {
  const labels: Record<Detail, string> = {
    model: text("workbench.settings-usage.by-model"), project: text("workbench.settings-usage.by-project"), plugin: text("workbench.settings-usage.by-plugin"),
  };
  const by = state.detail;
  const controls = choices("detail", text("workbench.settings-usage.details"), labels, by);
  const summary = state.summaries.get(by);
  if (!summary) return controls + loading();
  const headers = by === "model" ? [text("workbench.settings-usage.model"), text("workbench.settings-usage.calls"),
    text("workbench.settings-usage.prompt"), text("workbench.settings-usage.ordinary"), text("workbench.settings-usage.read"),
    text("workbench.settings-usage.write"), text("workbench.model-price.output"), text("workbench.settings-usage.cost")]
    : [by === "project" ? text("workbench.settings-usage.where") : text("workbench.settings-usage.plugins"), text("workbench.settings-usage.calls"),
      text("workbench.settings-usage.cost"), text("workbench.settings-usage.saving")];
  const rows = summary.groups.filter(group => group.model.requests).sort((a, b) => b.model.requests - a.model.requests).map(group =>
    by === "model" ? modelRow(group, state) : [esc(label(state.names, by, group.key)), num(group.model.requests), cost(group.model), savings(group.model)]);
  return `<section>${controls}<div class="usage-scroll" tabindex="0" role="region" aria-label="${esc(labels[by])}">
    <table><thead><tr>${headers.map(item => `<th scope="col">${esc(item)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map(([name, ...cells]) => `<tr><th scope="row">${name}</th>${cells.map(value => `<td>${value}</td>`).join("")}</tr>`).join("")}</tbody></table>
    </div>${omitted(summary)}
    <p class="usage-note">${esc(text("workbench.settings-usage.explain"))} <a href="/settings/models">${esc(text("workbench.settings-usage.model-settings"))}</a></p>
    </section>`;
}

function times(row: ObservationSummaryGroup, by: Activity) {
  switch (by) {
    case "role": case "prompt": return row.starts ?? 0;
    case "skill": return row.skills.effective;
    default: return row.actions.calls;
  }
}

function popular(state: UsageState): string {
  const labels: Record<Activity, string> = {
    plugin: text("workbench.settings-usage.plugins"), action: text("workbench.settings-usage.actions"), skill: text("workbench.settings-usage.skills"),
    role: text("workbench.settings-usage.roles"), prompt: text("workbench.settings-usage.prompts"), mcp: text("workbench.settings-usage.mcp"),
  };
  const by = state.activity, summary = state.summaries.get(by);
  const title = text("workbench.settings-usage.frequent");
  const head = `<div class="usage-line"><h2>${esc(title)}</h2>${choices("activity", title, labels, by)}</div>`;
  if (!summary) return head + loading();
  const rows = summary.groups.filter(row => row.key && times(row, by)).sort((a, b) => times(b, by) - times(a, by));
  const list = rows.map(row => {
    const source = by === "action" && row.provider_id ? label(state.names, "plugin", row.provider_id) : "";
    return `<li><span>${esc(label(state.names, by, row.key))}${low(source)}</span><strong>${esc(text("workbench.settings-usage.times", { count: count(times(row, by)) }))}</strong></li>`;
  }).join("");
  return `<section class="usage-popular">${head}${list ? `<ul>${list}</ul>` : low(text("workbench.settings-usage.no-activity"))}${omitted(summary)}</section>`;
}

function gaps({ gaps, recording }: ObservationSummary): string {
  const notices: string[] = [];
  if (recording.state === "paused") notices.push(text("workbench.settings-usage.paused"));
  if (recording.state === "catching_up") notices.push(text("workbench.settings-work-records.catchup-body"));
  if (gaps.length) notices.push(text("workbench.settings-usage.gaps"));
  if (recording.complete_since && gaps.some(gap => gap.state === "expired")) {
    notices.push(text("workbench.settings-usage.since", { when: dateArg(recording.complete_since, "datetime") }));
  }
  return notices.length ? `<aside>${notices.map(note => `<p>${esc(note)}</p>`).join("")}<a href="/settings/work-records">${esc(text("workbench.settings-sections.work-records"))}</a></aside>` : "";
}

export const loading = () => `<p class="mw-loading" role="status">${esc(text("workbench.settings-usage.loading"))}</p>`;
export const off = () => `<p class="usage-note">${esc(text("workbench.settings-usage.off"))}</p>`;
export function renderUsage(state: UsageState): string {
  const summary = state.summaries.get("model");
  if (!summary) return filters(state) + loading();
  const daily = state.summaries.get("day");
  const report = summary.totals.model.requests
    ? overview(summary) + (daily ? dailyCosts(daily, state.window.days) : "") + details(state)
    : `<p class="usage-note">${esc(text("workbench.settings-usage.no-calls"))}</p>`;
  return filters(state) + report + gaps(summary) + popular(state);
}
