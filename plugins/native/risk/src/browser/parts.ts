import { escapeHtml as esc, renderBadge, renderButton, renderSeverityGrid, renderStatusMark, renderToggle, type MwButtonOptions } from "@molis-ai/molis-work-plugin-sdk/ui";
import { riskSeverity } from "../model.js";
import type { RiskLevel, RiskRecord, RiskStatus } from "./types.js";

const STATUS_WORD = { open: "risk.status.open", mitigating: "risk.status.mitigating", accepted: "risk.status.accepted", closed: "risk.status.closed" } as const;
const LEVEL_WORD = { high: "risk.level.high", low: "risk.level.low", medium: "risk.level.medium" } as const;
const AXIS_WORD = { impact: "risk.field.impact", likelihood: "risk.field.likelihood" } as const;

export const statusLabel = (status: RiskStatus) => globalThis.t.text(STATUS_WORD[status]);
export const levelLabel = (level: RiskLevel) => globalThis.t.text(LEVEL_WORD[level]);
export const axisLabel = (axis: keyof typeof AXIS_WORD) => globalThis.t.text(AXIS_WORD[axis]);

/**
 * A risk's status on the state ring: an open risk is not yet handled (idle), one being mitigated is under way (`running`, which spins
 * for as long as it is mitigated, as the person decided on 2026-12-18), an accepted one is held as it is (paused). Amber is kept for
 * what waits on the person (DESIGN.md「Palette」), which an open risk does not by itself.
 */
const STATUS_MARK: Record<RiskStatus, { tone: "idle" | "progress" | "hold" | "done"; state: "idle" | "running" | "paused" | "done" }> = {
  open: { tone: "idle", state: "idle" }, mitigating: { tone: "progress", state: "running" },
  accepted: { tone: "hold", state: "paused" }, closed: { tone: "done", state: "done" },
};
export const statusMark = (status: RiskStatus) => renderStatusMark({ label: statusLabel(status), plain: true, ...STATUS_MARK[status] });

/** A risk that is accepted or closed steps back in a list; its row still opens it (DESIGN.md「Rows at rest」). */
export const atRest = (status: RiskStatus) => status === "accepted" || status === "closed";

const LEVEL_INDEX: Record<RiskLevel, number> = { low: 1, medium: 2, high: 3 };
/** The level in words; the severity grid beside it carries the colour, so the words stay neutral. */
export const levelBadge = (axis: "impact" | "likelihood", level: RiskLevel) =>
  renderBadge({ label: `${axisLabel(axis)} ${levelLabel(level)}`, tone: "neutral" });

/** Where the risk sits: impact up, likelihood across; the lit cell's tone is its seriousness, and the words say both axes. */
export function severityGrid(risk: Pick<RiskRecord, "impact" | "likelihood">, size: "small" | "large" = "small") {
  const severity = riskSeverity(risk);
  return renderSeverityGrid({ row: LEVEL_INDEX[risk.impact], column: LEVEL_INDEX[risk.likelihood], size,
    tone: severity === "high" ? "danger" : severity === "medium" ? "warning" : "neutral",
    // The badges beside it name both levels; axis titles would say the same a third time.
    label: globalThis.t.text("risk.grid.label", { impact: levelLabel(risk.impact), likelihood: levelLabel(risk.likelihood) }) });
}

/** A button that names what it does in `data-rk-act` (and `data-rk-value`). */
export function act(label: string, action: string, options: Omit<MwButtonOptions, "label"> & { value?: string } = {}) {
  const { value, attrs, ...rest } = options;
  return renderButton({ variant: "secondary", size: "sm", ...rest, label, attrs: { ...attrs, "data-rk-act": action, ...(value === undefined ? {} : { "data-rk-value": value }) } });
}

/** A row of choices, one pressed; each keeps the focus across a redraw of the page (`data-rk-focus`). */
export function choices(label: string, action: string, items: readonly { value: string; label: string }[], current: string) {
  return `<div class="mw-toggle-group" role="group" aria-label="${esc(label)}">${items.map(item => renderToggle({ label: item.label, pressed: item.value === current,
    attrs: { "data-rk-act": action, "data-rk-value": item.value, "data-rk-focus": `${action}:${item.value}` } })).join("")}</div>`;
}

export const section = (title: string, body: string, extra = "", name = "") =>
  `<section class="rk-sec"${name ? ` data-rk-section="${esc(name)}"` : ""}><div class="rk-sec__head"><h3 class="rk-h">${esc(title)}</h3>${extra}</div>${body}</section>`;

export const prose = (value: string) => (value.trim() ? `<p class="rk-prose">${esc(value)}</p>` : `<p class="rk-muted">—</p>`);

export const when = (iso: string | null | undefined) => (iso ? globalThis.format.date(iso, "datetime") : "");

/** A read still under way: the platform's loading line, whose ring and words appear only past the wait threshold. */
export const loading = () => `<p class="mw-loading rk-loading" role="status" aria-busy="true">${esc(globalThis.t.text("risk.overview.loading"))}</p>`;
