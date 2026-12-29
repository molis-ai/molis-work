import type { AgentConversationCompactStatus } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import type { CodingSessionUsage as UsageTotal } from "../session-window.js";
import { format, formatCostAmount, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createElement as el } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { PagePorts } from "./dom.js";

/** What the session read says about spending (src/usage.ts, routes-sessions.ts write it). */
export interface UsageData {
  readonly run_count: number;
  readonly usage_total?: UsageTotal | null;
  readonly budget?: { readonly tokens: number } | null;
  /** The conversation was compacted after its latest round: that round's figure no longer says what the next one sends. */
  readonly compacted?: true;
  /** It is being compacted now, with no round running. */
  readonly compacting?: true;
  /** An ask that outlived the latest round came to nothing. */
  readonly compact_missed?: true;
}

/** The run the meter reads the context of. */
export interface MeterRun {
  readonly frozen?: { readonly model_context?: { readonly window_tokens?: number }; readonly compaction?: { readonly above_tokens: number } };
  readonly usage?: { readonly context?: { readonly tokens?: number; readonly coverage?: string } };
}

export type UsageMeterPorts = PagePorts;

export interface UsageMeter {
  /** Draws the meter for the session read and its latest run (none: the meter hides). */
  render(data: UsageData, run: MeterRun | null | undefined): void;
  /** Compacts the open session now; the panel's button and `/compact` are the same command. */
  compact(): Promise<void>;
}

interface MeterView { readonly data: UsageData; readonly run: MeterRun | null | undefined }

const RING = 2 * Math.PI * 8;

const n = (value: unknown) => format.number(Number(value));
const short = (value: number) => format.number(value, "compact");

const contextOf = (run: MeterRun | null | undefined) => {
  const windowTokens = run?.frozen?.model_context?.window_tokens, used = run?.usage?.context?.tokens;
  return { windowTokens, used, share: windowTokens && used !== undefined ? used / windowTokens : null, coverage: run?.usage?.context?.coverage };
};
const spentOf = (data: UsageData) => data.usage_total ? data.usage_total.tokens.input + data.usage_total.tokens.output : 0;

/** The panel's pieces, drawn from the view the meter holds. `budgetSaved` lets the meter say the budget line again. */
interface PanelParts { readonly ports: UsageMeterPorts; readonly panel: HTMLElement; readonly budgetSaved: () => void; readonly setBudgetDirty: (dirty: boolean) => void;
  readonly compacting: () => boolean; readonly compact: () => Promise<void> }

const section = (panel: HTMLElement, title: string) => {
  const node = el("section");
  node.append(el("h3", "", title));
  panel.append(node);
  return node;
};

/** The context bar, when it is compacted by itself, and the button that does it now. */
function drawContext({ ports, panel, compacting, compact }: PanelParts, { data, run }: MeterView) {
  const context = contextOf(run), above = run?.frozen?.compaction?.above_tokens;
  const box = section(panel, uiText.text("coding.meter.context"));
  if (data.compacted) {
    box.append(el("p", "", uiText.text("coding.meter.compacted")));
  } else if (context.used === undefined) {
    box.append(el("p", "coding-meter-note", uiText.text("coding.meter.no-count")));
  } else {
    const bar = el("div", "coding-meter-bar"), level = el("span");
    level.style.width = (context.share === null ? 0 : Math.min(100, context.share * 100)) + "%";
    bar.append(level);
    bar.dataset.tone = (context.share ?? 0) >= 0.85 ? "attention" : "";
    const count = n(context.used) + (context.windowTokens ? " / " + n(context.windowTokens) : "");
    const figure = uiText.text(context.coverage === "reported" ? "coding.meter.tokens" : "coding.meter.about", { amount: count })
      + (context.share === null ? "" : " · " + Math.round(context.share * 100) + "%");
    const source = context.coverage === "reported" ? uiText.text("coding.meter.prompt-reported", { number: data.run_count })
      : context.coverage === "partial" ? uiText.text("coding.meter.prompt-partial", { number: data.run_count })
      : uiText.text("coding.meter.prompt-estimated", { number: data.run_count });
    box.append(el("p", "coding-meter-figure", figure), bar, el("p", "coding-meter-note", context.windowTokens ? source : uiText.text("coding.meter.no-window", { source })));
  }
  if (above) box.append(el("p", "", uiText.text("coding.meter.next", { tokens: n(above) })));
  if (!data.run_count) return;
  const button = el("button", "mw-btn mw-btn--ghost", uiText.text(compacting() ? "coding.meter.compact-doing" : "coding.meter.compact"));
  button.type = "button";
  button.disabled = compacting();
  ports.lifetime.listen(button, "click", () => void compact());
  box.append(button);
}

const QUALIFIERS = { partial: "coding.usage-line.partial", estimated: "coding.usage-line.estimated", "partial-estimated": "coding.usage-line.partial-estimated" } as const;

/** How much of the person's budget is used, as far as the usage was recorded; with no budget, what one would count. */
function budgetLine(data: UsageData): string {
  const { budget, usage_total: total } = data;
  if (!budget) return uiText.text("coding.meter.budget-how");
  const sources = total ? [total.coverage.input, total.coverage.output] : data.run_count ? ["unknown" as const] : [], spent = spentOf(data), limit = short(budget.tokens);
  if (sources.includes("unknown")) return uiText.text("coding.meter.budget-unknown", { budget: limit });
  const doubt = (["partial-estimated", "partial", "estimated"] as const).find(source => sources.includes(source));
  return uiText.text("coding.meter.budget-used", { spent: short(spent), budget: limit, qualifier: doubt ? uiText.text(QUALIFIERS[doubt]) : "", percent: Math.round(spent / budget.tokens * 100) });
}

/** What the session has used, as a list. */
function drawUsage({ panel }: PanelParts, total: UsageTotal) {
  const usage = section(panel, uiText.text("coding.meter.usage")), list = el("dl");
  const row = (key: string, value: string) => list.append(el("dt", "", key), el("dd", "", value));
  row(uiText.text("coding.meter.rounds"), n(total.rounds));
  const labels = { input: "coding.usage-line.input", output: "coding.usage-line.output", cached_input: "coding.usage-line.cached_input" };
  for (const key of ["input", "output", "cached_input"] as const) {
    const source = total.coverage[key], value = total.tokens[key];
    const amount = source === "unknown" || value === undefined ? uiText.text("coding.usage-line.unknown", { label: "" }).trim()
      : n(value) + " tokens" + (source === "reported" ? "" : uiText.text(QUALIFIERS[source]));
    row(uiText.text(labels[key]), amount);
  }
  if (total.compactions) row(uiText.text("coding.meter.compactions"), uiText.text("coding.meter.compactions-value", { calls: total.compactions.calls, tokens: n(total.compactions.tokens.input + total.compactions.tokens.output) }));
  row(uiText.text("coding.usage-line.cost_usd"), total.cost_usd !== undefined ? "$" + formatCostAmount(total.cost_usd, "en-US", 4) : uiText.text("coding.meter.cost-unknown"));
  usage.append(list);
  if (total.uncertain_rounds) usage.append(el("p", "coding-meter-note", uiText.text("coding.meter.uncertain", { count: total.uncertain_rounds })));
  if (total.compactions && total.cost_usd !== undefined) usage.append(el("p", "coding-meter-note", uiText.text("coding.meter.compaction-cost")));
}

/** The line the person sets for the session, and how much of it is spent. */
function drawBudget({ ports, panel, budgetSaved, setBudgetDirty }: PanelParts, data: UsageData) {
  const { lifetime, api, current, status, refresh } = ports;
  const budget = data.budget;
  const limit = section(panel, uiText.text("coding.meter.budget")), form = el("form", "coding-meter-budget"), input = el("input", "mw-input"), save = el("button", "mw-btn mw-btn--secondary", uiText.text("coding.meter.save"));
  input.type = "number";
  input.min = "0.0001";
  input.step = "any";
  input.inputMode = "decimal";
  input.placeholder = uiText.text("coding.meter.no-budget");
  input.value = budget ? String(budget.tokens / 1e4) : "";
  input.setAttribute("aria-label", uiText.text("coding.meter.budget-label"));
  save.type = "submit";
  form.append(input, el("span", "", uiText.text("coding.meter.budget-unit")), save);
  lifetime.listen(input, "input", () => setBudgetDirty(true));
  lifetime.listen(form, "submit", async (event) => {
    event.preventDefault();
    const value = input.value.trim();
    const parsed = value ? Number(value) : null;
    const tokens = parsed !== null ? Math.round(parsed * 1e4) : null;
    if (value && (parsed === null || !Number.isFinite(parsed) || tokens === null || !Number.isSafeInteger(tokens) || tokens < 1 || tokens / 1e4 !== parsed)) {
      status(uiText.text("coding.server.budget-range"), true);
      return;
    }
    save.disabled = true;
    try {
      await api("/sessions/" + encodeURIComponent(current()), "PATCH", { budget: tokens === null ? null : { tokens } });
      budgetSaved();
      status(tokens ? uiText.text("coding.meter.budget-saved") : uiText.text("coding.meter.budget-cleared"));
      await refresh();
    } catch (error) {
      if (!lifetime.alive) return;
      status({ error });
    } finally {
      save.disabled = false;
    }
  });
  limit.append(form, el("p", "coding-meter-note", budgetLine(data)));
}

/**
 * How full the context is and what the session has used, next to the send button, like the context ring in Cursor or
 * Claude Code's /context and /cost. The figures are the Host's: the latest call's whole prompt against the window the
 * round was packed for, and the session's recorded usage. A figure that is not known says so instead of reading as 0.
 * The budget is the person's own line; reaching it is reported and never stops a round.
 */
export function usageMeter(ports: UsageMeterPorts): UsageMeter {
  const { lifetime, q, api, current, status, refresh } = ports;
  const root = q("[data-coding-meter]"), toggle = q("[data-coding-meter-toggle]"), panel = q("[data-coding-meter-panel]"), fill = q<SVGElement>("[data-coding-meter-fill]"), label = q("[data-coding-meter-label]");
  const summaryBox = el("div"), budgetBox = el("div");
  let view: MeterView | null = null, owner = "", warned = "", quiet = true;
  let drawnKey = "", budgetDirty = false, rereading = false;
  // The meter stays out of the way until the context or the budget is close to its limit, or the person opens it
  // (the palette's 「上下文与用量」); screen-polish §6.3.
  const show = () => { root.hidden = !view?.run || (quiet && panel.hidden); root.dataset.available = String(Boolean(view?.run)); };
  const asked = new Set<string>();
  /** Sessions with an ask nobody here waits for, by how many rounds they have; undefined until they are next read. */
  const outliving = new Map<string, number | undefined>();
  const compacting = () => asked.has(current()) || Boolean(view?.data.compacting);
  /** An ask that outlives its round has nobody waiting for the answer: what came of it is said here, once. */
  const tell = () => {
    if (!view || !view.data.compacting && !outliving.has(owner)) return;
    const { data } = view, same = (outliving.get(owner) ?? data.run_count) === data.run_count;
    if (data.compacting || same && !data.compacted && !data.compact_missed) { outliving.set(owner, data.run_count); return; }
    outliving.delete(owner);
    if (same) status(uiText.text(data.compacted ? "coding.meter.compact-done" : "coding.meter.compact-missed"));
  };
  /** An idle session's compaction waits for the model, so the page says so meanwhile; a session left since hears nothing. */
  const compact = async () => {
    const id = current();
    if (!id || compacting()) return;
    const say = (...said: Parameters<typeof status>) => { if (lifetime.alive && current() === id) status(...said); };
    // The part about the context only: a budget being typed below keeps its number and its focus.
    const redraw = () => { if (lifetime.alive && current() === id && !panel.hidden) { drawnKey = ""; draw(); } };
    asked.add(id);
    redraw();
    say(uiText.text("coding.meter.compact-doing"));
    try {
      const done = await api<{ status: AgentConversationCompactStatus }>("/sessions/" + encodeURIComponent(id) + "/compact", "POST", {});
      if (done.status === "requested") {
        // Said before the session is read again: that read may already have what came of it.
        say(uiText.text("coding.meter.compact-requested"));
        outliving.set(id, undefined);
        asked.delete(id);
        if (current() === id) await refresh();
        return;
      }
      if (current() === id) await refresh();
      say(uiText.text(done.status === "compacted" ? "coding.meter.compact-done" : "coding.meter.compact-nothing"));
    } catch (error) {
      say({ error });
    } finally {
      asked.delete(id);
      redraw();
    }
  };
  const parts: PanelParts = {
    ports,
    panel,
    compacting,
    compact,
    budgetSaved: () => {
      warned = "";
      budgetDirty = false;
      drawnKey = "";
    },
    setBudgetDirty: dirty => {
      budgetDirty = dirty;
    },
  };
  const panelKey = (next: MeterView) => JSON.stringify([owner, next.data.run_count, next.data.usage_total, next.data.budget, next.data.compacted, next.data.compacting, next.run?.frozen?.model_context, next.run?.frozen?.compaction, next.run?.usage?.context]);
  const draw = (force = false) => {
    if (!view) return;
    const nextKey = panelKey(view);
    if (!force && nextKey === drawnKey) return;
    const existingInput = budgetBox.querySelector<HTMLInputElement>("form.coding-meter-budget input");
    const budgetActive = Boolean(existingInput && budgetBox.contains(document.activeElement));
    drawnKey = nextKey;
    if (!summaryBox.isConnected || !budgetBox.isConnected) {
      panel.replaceChildren(summaryBox, budgetBox);
    }
    summaryBox.replaceChildren();
    drawContext({ ...parts, panel: summaryBox }, view);
    if (view.data.usage_total) {
      drawUsage({ ...parts, panel: summaryBox }, view.data.usage_total);
      if (!force && (budgetActive || budgetDirty) && budgetBox.childElementCount > 0) {
        const note = budgetBox.querySelector<HTMLElement>(".coding-meter-note");
        if (note) note.textContent = budgetLine(view.data);
      } else {
        budgetBox.replaceChildren();
        drawBudget({ ...parts, panel: budgetBox }, view.data);
      }
    } else {
      budgetBox.replaceChildren();
      budgetDirty = false;
    }
  };
  const open = (on: boolean) => {
    panel.hidden = !on;
    show();
    toggle.setAttribute("aria-expanded", String(on));
    if (on) {
      budgetDirty = false;
      draw(true);
      panel.querySelector<HTMLElement>("button,input")?.focus({ preventScroll: true });
    } else {
      budgetDirty = false;
      drawnKey = "";
    }
  };
  lifetime.listen(toggle, "click", () => open(panel.hidden));
  lifetime.listen(panel, "keydown", event => {
    if (event instanceof KeyboardEvent && event.key === "Escape") {
      event.stopPropagation();
      open(false);
      toggle.focus();
    }
  });
  lifetime.listen(document, "pointerdown", event => {
    if (!panel.hidden && !(event.target instanceof Node && root.contains(event.target))) open(false);
  });
  return {
    render(data, run) {
      if (owner !== current()) {
        owner = current();
        warned = "";
        open(false);
      }
      view = { data, run };
      if (!asked.has(owner)) tell();
      // Nothing streams while no round runs: a conversation being compacted is read again until it is done.
      if (data.compacting && !rereading && !asked.has(owner)) {
        rereading = true;
        void lifetime.delay(1_500).then(() => { rereading = false; return refresh(); }).catch(() => { rereading = false; });
      }
      if (!run) { show(); return; }
      const context = contextOf(run), budget = data.budget, spent = spentOf(data), over = budget && spent >= budget.tokens, near = budget && spent >= budget.tokens * 0.8;
      const share = context.share === null || data.compacted ? null : Math.min(1, context.share);
      fill.style.strokeDasharray = (share === null ? 0 : share * RING) + " " + RING;
      root.dataset.tone = over || (share ?? 0) >= 0.85 ? "attention" : "";
      quiet = !root.dataset.tone && !near;
      show();
      label.textContent = over ? uiText.text("coding.meter.over") : data.compacted ? uiText.text("coding.meter.compacted-label") : share === null ? uiText.text("coding.meter.context") : Math.round(share * 100) + "%";
      const state = data.compacted ? uiText.text("coding.meter.compacted-state") : share === null ? uiText.text("coding.meter.share-unknown") : uiText.text("coding.meter.share", { percent: Math.round(share * 100) });
      toggle.setAttribute("aria-label", over ? uiText.text("coding.meter.toggle-over", { state }) : uiText.text("coding.meter.toggle", { state }));
      // Crossing the budget is said once, where the person is looking; the round carries on.
      const mark = over ? "over" : near ? "near" : "";
      if (mark && warned !== mark) {
        warned = mark;
        const message = over ? uiText.text("coding.meter.over-status", { spent: short(spent), budget: short(budget?.tokens ?? 0) }) : uiText.text("coding.meter.near-status", { spent: short(spent), budget: short(budget?.tokens ?? 0) });
        status(message);
      }
      if (!panel.hidden) draw();
    },
    compact,
  };
}
