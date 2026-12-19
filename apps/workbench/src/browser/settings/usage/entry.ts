import type { ObservationSettingsView, ObservationSummary } from "@molis-ai/molis-work-contracts/services/observation";
import { invalidateUsage, watchUsage } from "../../work-records/usage-consent.js";
import { ALL, esc, readPrices, text, usageWindow, type Activity, type Detail, type Period, type Split, type UsageState } from "./common.js";
import { bindDays } from "./chart.js";
import { priceEditor } from "./editor.js";
import { addUsageStyles } from "./styles.js";
import { filters, loading, off, renderUsage } from "./view.js";

const mounted = new WeakMap<HTMLElement, () => void>();
const settings = (signal: AbortSignal) => molisWorkRequest<ObservationSettingsView>("/api/observation/settings", {
  body: {}, readOnly: true, signal, fallback: text("workbench.settings-usage.unavailable"),
});

/** One visible settings view, one dated set of summaries. No counts survive permission changes or leaving the page. */
export function mount(root: HTMLElement): void {
  const existing = mounted.get(root);
  if (existing) return existing();
  addUsageStyles();
  const body = root.querySelector<HTMLElement>("[data-usage-body]")!;
  const toggle = root.querySelector<HTMLInputElement>("[data-usage-enabled]")!;
  const state: UsageState = {
    period: "month", project: ALL, detail: "model", activity: "plugin", names: JSON.parse(root.dataset.usageNames!),
    projects: [], prices: [], window: usageWindow("month", ALL), summaries: new Map(),
  };
  let active: AbortController | undefined, reading: AbortController | undefined, writing = false;
  const editor = priceEditor(root, invalidateUsage);
  const current = (run: AbortController) => root.isConnected && !run.signal.aborted && active && reading === run;
  const clear = () => {
    reading?.abort();
    reading = undefined;
    editor.close();
    state.summaries.clear();
    state.prices = [];
    body.replaceChildren();
  };
  const failure = (reason: unknown) => {
    clear();
    body.innerHTML = `<p role="alert"></p><button class="mw-btn" type="button" data-usage-retry>${esc(text("common.control.retry"))}</button>`;
    molisWorkRequest.show(body.querySelector("p")!, reason, text("workbench.settings-usage.unavailable"));
  };
  const sameScope = (snapshot: ObservationSettingsView) => snapshot.uses.statistics === toggle.checked
    && snapshot.statistics_projects.length === state.projects.length && snapshot.statistics_projects.every((id, i) => state.projects[i] === id);

  const draw = () => {
    const focus = document.activeElement;
    const held = focus && body.contains(focus) ? [...focus.attributes].find(a => a.name.startsWith("data-usage-")) : undefined;
    body.innerHTML = renderUsage(state);
    if (held) body.querySelector<HTMLElement>(`[${held.name}="${CSS.escape(held.value)}"]`)?.focus({ preventScroll: true });
  };

  /** Ask only for visible breakdowns. Switching between already read tabs neither rescans the store nor changes the window. */
  const display = async () => {
    reading?.abort();
    const run = reading = new AbortController();
    const missing = [...new Set<Split>(["model", state.detail, state.activity])].filter(by => !state.summaries.has(by));
    const query = (group_by: Split) => molisWorkRequest<ObservationSummary>("/api/observation/summary", {
      body: { ...state.window.filter, group_by }, signal: run.signal, readOnly: true, fallback: text("workbench.settings-usage.unavailable"),
    });
    try {
      const first = !state.summaries.has("model");
      if (!first) {
        const checked = await settings(run.signal);
        if (!current(run)) return;
        if (!sameScope(checked)) return void reload();
      }
      draw();
      if (!missing.length) return;
      const [found, prices] = await Promise.all([
        Promise.all(missing.map(async by => [by, await query(by)] as const)),
        first ? readPrices(run.signal) : state.prices,
      ]);
      if (!current(run)) return;
      const next = new Map([...state.summaries, ...found]);
      if (first && next.get("model")!.totals.model.cost.by_currency.length) next.set("day", await query("day"));
      if (!current(run)) return;
      const check = await settings(run.signal);
      if (!current(run)) return;
      if (!sameScope(check)) return void reload();
      state.prices = prices;
      state.summaries = next;
      draw();
    } catch (error) {
      if (current(run)) failure(error);
    }
  };

  async function reload() {
    clear();
    if (!active || writing) return;
    const run = reading = new AbortController();
    body.innerHTML = loading();
    toggle.disabled = true;
    try {
      const view = await settings(run.signal);
      if (!current(run)) return;
      toggle.checked = view.uses.statistics;
      toggle.disabled = false;
      state.projects = view.statistics_projects;
      if (!toggle.checked) { body.innerHTML = off(); return; }
      if (state.project && state.project !== ALL && !state.projects.includes(state.project)) {
        // Losing a project never silently widens this view to every other project.
        body.innerHTML = filters(state) + `<p role="alert">${esc(text("workbench.observation.error.project-unavailable"))}</p>`;
        return;
      }
      state.window = usageWindow(state.period, state.project);
      void display();
    } catch (error) {
      if (current(run)) failure(error);
    }
  }

  toggle.addEventListener("change", async () => {
    if (writing) return;
    const statistics = toggle.checked;
    writing = toggle.disabled = true;
    clear();
    body.innerHTML = loading();
    try {
      await molisWorkRequest("/api/observation/settings/set", {
        body: { uses: { statistics } }, fallback: text("workbench.settings-usage.save-failed"),
      });
    } catch (error) {
      // On a lost response re-read the authoritative setting. Never retry the write automatically.
      window.molisToast?.(molisWorkRequest.text(error, text("workbench.settings-usage.save-failed")), { tone: "error" });
    } finally {
      writing = false;
      invalidateUsage();
    }
  });
  body.addEventListener("change", event => {
    const select = event.target as HTMLSelectElement;
    if (!select.matches("[data-usage-space]")) return;
    state.project = select.value;
    void reload();
  });
  body.addEventListener("click", event => {
    const button = (event.target as Element).closest("button");
    if (!button) return;
    const data = button.dataset;
    if (data.usageRetry !== undefined) return void reload();
    if (data.usagePrice !== undefined) {
      const choice = state.prices[Number(data.usagePrice)];
      if (choice) editor.open(choice, button);
    } else if (data.usagePeriod) {
      state.period = data.usagePeriod as Period;
      void reload();
    } else if (data.usageDetail || data.usageActivity) {
      if (data.usageDetail) state.detail = data.usageDetail as Detail;
      if (data.usageActivity) state.activity = data.usageActivity as Activity;
      void display();
    }
  });
  bindDays(body);

  // A change in another window is signalled immediately. Recheck on focus and while visible for changes made outside the browser.
  const leave = () => {
    active?.abort();
    active = undefined;
    clear();
    toggle.disabled = true;
  };
  const show = () => {
    if (active || document.hidden || !root.isConnected) return;
    active = new AbortController();
    const { signal } = active;
    const check = async () => {
      if (writing || toggle.disabled) return;
      const before = reading;
      try {
        const view = await settings(signal);
        if (!signal.aborted && before === reading && !sameScope(view)) void reload();
      } catch (error) {
        if (!signal.aborted && before === reading) failure(error);
      }
    };
    watchUsage(() => void reload(), signal);
    window.addEventListener("focus", check, { signal });
    window.addEventListener("pagehide", leave, { signal });
    const tick = window.setInterval(check, 10_000);
    signal.addEventListener("abort", () => clearInterval(tick), { once: true });
    void reload();
  };
  // The settings cover can retain a hidden page or replace it altogether. Neither holds a document listener.
  let visible: AbortController | undefined;
  const visibility = () => {
    if (document.hidden || !root.isConnected || !root.getClientRects().length) leave();
    else show();
  };
  const watch = new IntersectionObserver(entries => {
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
  });
  watch.observe(root);
  mounted.set(root, visibility);
}
