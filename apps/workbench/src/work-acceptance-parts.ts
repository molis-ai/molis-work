import type { AcceptanceCheck, AcceptanceHistoryEntry, AcceptanceRequirementState, AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { listArg, escapeHtml, icon, renderButton, renderStateRing, t as uiText, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";

const GAP_WORD = {
  check_failed: "workbench.acceptance.gap-check_failed",
  contradicted: "workbench.acceptance.gap-contradicted",
  evidence_missing: "workbench.acceptance.gap-evidence_missing",
  evidence_stale: "workbench.acceptance.gap-evidence_stale",
  evidence_unreadable: "workbench.acceptance.gap-evidence_unreadable",
  wrong_object: "workbench.acceptance.gap-wrong_object",
} as const;
const GAP_WHY = {
  check_failed: "workbench.acceptance.gap-check_failed-why",
  contradicted: "workbench.acceptance.gap-contradicted-why",
  evidence_missing: "workbench.acceptance.gap-evidence_missing-why",
  evidence_stale: "workbench.acceptance.gap-evidence_stale-why",
  evidence_unreadable: "workbench.acceptance.gap-evidence_unreadable-why",
  wrong_object: "workbench.acceptance.gap-wrong_object-why",
} as const;

/**
 * The requirement column and its summary on an event card (specs/proactive-assistant §7.3.1, PWA-144～147; approved specimen
 * docs/design/work-line-32, 「逐项审阅」 and ⑦). Drawn from `acceptance.read@1` as it is: what stands for each requirement is decided
 * by its owner (modules/acceptance), never here. That the work ran, what was verified and what the person accepted are three
 * readings, shown apart; a state is always a ring and words together, never colour alone.
 */
const ring = (state: StateRingState) => renderStateRing({ state, size: 14 });
const badge = (words: string, tone: "neutral" | "success" | "warning") => `<span class="mw-badge mw-badge--${tone}">${escapeHtml(words)}</span>`;

/** The one word that says how a requirement stands, with its ring. The order is the order a person needs: their own word, then rework, then gaps. */
function standing(item: AcceptanceRequirementState): { ring: StateRingState; badge: string; why: string } {
  const on = item.stands_on ?? "";
  if (item.person === "accepted") return { ring: "done", badge: badge(uiText.text(item.carried ? "workbench.acceptance.carried" : "workbench.acceptance.accepted", { version: on }), "success"), why: item.carried ? uiText.text("workbench.acceptance.carried-why") : "" };
  if (item.recheck === "returned") return { ring: "running", badge: badge(uiText.text("workbench.acceptance.returned"), "warning"), why: item.decision?.note ?? "" };
  if (item.recheck === "requirement_changed") return { ring: "approval", badge: badge(uiText.text("workbench.acceptance.requirement-changed"), "warning"), why: uiText.text("workbench.acceptance.requirement-changed-why") };
  if (item.stands_on === null) return { ring: "queued", badge: badge(uiText.text("workbench.acceptance.not-delivered"), "neutral"), why: "" };
  if (item.gap) return { ring: "approval", badge: badge(uiText.text(GAP_WORD[item.gap]), "warning"), why: uiText.text(GAP_WHY[item.gap]) };
  if (item.person === "pending") return { ring: "approval", badge: badge(uiText.text(item.carried ? "workbench.acceptance.rechecked-needs-you" : "workbench.acceptance.needs-you", { version: on }), "warning"), why: "" };
  return { ring: "done", badge: badge(uiText.text(item.carried ? "workbench.acceptance.carried" : "workbench.acceptance.checked", { version: on }), "success"), why: item.carried ? uiText.text("workbench.acceptance.carried-why") : "" };
}

const checkLine = (check: AcceptanceCheck) => `<p class="work-req-note">${escapeHtml(uiText.text("workbench.acceptance.check-line", { reporter: check.reported_by, kind: uiText.text(check.kind === "hands_on" ? "workbench.acceptance.hands-on" : "workbench.acceptance.engineering"), method: check.method }))}<span class="work-req-observed">${escapeHtml(check.observed)}</span></p>`;
const evidence = (check: AcceptanceCheck | null) => !check?.evidence.length ? "" : `<div class="work-req-evidence">${check.evidence.map(reference =>
  `<span class="work-req-chip">${icon(reference.kind === "artifact_version" ? "file" : "terminal")}${escapeHtml(reference.kind === "artifact_version" ? uiText.text("workbench.acceptance.evidence-artifact") : uiText.text("workbench.acceptance.evidence-command"))}</span>`).join("")}</div>`;

// The first requirement entry of an item is what was asked; the later ones are its changes (the history is in time order).
function historyLine(entry: AcceptanceHistoryEntry, all: AcceptanceHistoryEntry[], restore: string): string {
  const words = entry.type === "evidence" ? uiText.text(entry.withdrawn ? "workbench.acceptance.history-attached-off" : "workbench.acceptance.history-attached", { title: entry.title }) : entry.type === "requirement" ? uiText.text(all.find(one => one.type === "requirement") === entry ? "workbench.acceptance.history-asked" : entry.by_person ? "workbench.acceptance.history-changed-by-you" : "workbench.acceptance.history-changed", { text: entry.statement })
    : entry.type === "delivery" ? uiText.text(entry.touched ? "workbench.acceptance.history-delivered" : "workbench.acceptance.history-delivered-untouched", { version: entry.version })
    : entry.type === "check" ? `${entry.checked_version} · ${entry.reported_by} · ${entry.method} · ${entry.observed} · ${uiText.text(entry.gap ? GAP_WORD[entry.gap] : entry.verdict === "contradicts" ? "workbench.acceptance.gap-contradicted" : "workbench.acceptance.history-checked")}`
    : `${entry.version} · ${(entry.decision === "accepted" ? uiText.text("workbench.acceptance.history-accepted") : entry.note ? uiText.text("workbench.acceptance.history-returned", { note: entry.note }) : uiText.text("workbench.acceptance.history-returned-plain"))}`;
  return `<li>${escapeHtml(words)}${restore}</li>`;
}

/** `attaching`: what was let go on a requirement, shown before it is attached. */
export interface RequirementColumnUi { readonly returning: string | null; readonly editing: string | null; readonly adding: boolean; readonly attaching: { readonly id: string; readonly items: readonly string[]; readonly files: boolean } | null; readonly busy: boolean; readonly error: string }

/** What the person put here themselves: each opens the version it is, and comes off again. */
function attached(item: AcceptanceRequirementState, disabled: { disabled?: string }): string {
  if (!item.attached.length) return "";
  return `<div class="work-req-attached"><small>${escapeHtml(uiText.text("workbench.acceptance.attached"))}</small>${item.attached.map(one =>
    `<div class="work-req-attachment"><button type="button" class="work-req-chip" data-acceptance-evidence="${escapeHtml(one.version_uuid)}" title="${escapeHtml(one.title)}">${icon("file")}<span>${escapeHtml(one.title)}</span></button>`
    + (one.earlier ? `<small>${escapeHtml(uiText.text("workbench.acceptance.attached-earlier"))}</small>` : "")
    + renderButton({ variant: "ghost", size: "sm", icon: "x", iconOnly: true, label: uiText.text("workbench.acceptance.attached-remove", { title: one.title }), attrs: { "data-acceptance-detach": one.evidence_id, ...disabled } }) + `</div>`).join("")}</div>`;
}

function card(item: AcceptanceRequirementState, lead: boolean, ui: RequirementColumnUi, delivered: boolean): string {
  const at = standing(item), id = escapeHtml(item.id), disabled = ui.busy ? { disabled: "" } : {};
  const open = item.stands_on !== null && item.person !== "accepted" && item.person !== "not_needed" && item.recheck !== "returned";
  const button = (key: string, variant: "primary" | "secondary", attrs: Record<string, string>) => renderButton({ variant, size: "sm", label: uiText.text(key), attrs: { ...attrs, ...disabled } });
  const form = (key: string, name: string, value: string) => `<textarea class="work-decision-note" data-acceptance-${name} rows="2" aria-label="${escapeHtml(uiText.text(key))}" placeholder="${escapeHtml(uiText.text(key))}"${ui.busy ? " disabled" : ""}>${escapeHtml(value)}</textarea>`
    + `<div class="work-card-actions">${button(name === "note" ? "workbench.acceptance.send-back" : "workbench.acceptance.save", "primary", { [`data-acceptance-${name}-send`]: "" })}${button("workbench.acceptance.cancel", "secondary", { "data-acceptance-cancel": "" })}</div>`;
  const offered = ui.attaching?.id === item.id ? ui.attaching : null;
  const attaching = offered ? `<div class="work-req-attaching"><p class="work-req-note">${uiText("workbench.acceptance.attach-what", { items: listArg(offered.items) })}</p><p class="work-req-note">${escapeHtml(uiText.text(offered.files ? "workbench.acceptance.attach-file-note" : "workbench.acceptance.attach-note"))}</p>`
      + `<div class="work-card-actions">${button("workbench.acceptance.attach", "primary", { "data-acceptance-attach": "" })}${button("workbench.acceptance.cancel", "secondary", { "data-acceptance-attach-cancel": "" })}</div></div>` : "";
  // What the person is writing here stays under what they let go on it.
  const actions = attaching + (ui.returning === item.id ? form("workbench.acceptance.return-why", "note", "") : ui.editing === item.id ? form("workbench.acceptance.edit-requirement", "text", item.statement)
    : open && !offered ? `<div class="work-card-actions">${button("workbench.acceptance.accept", lead ? "primary" : "secondary", { "data-acceptance-accept": "" })}${button("workbench.acceptance.return", "secondary", { "data-acceptance-return": "" })}</div>` : "");
  const edit = renderButton({ variant: "ghost", size: "sm", icon: "edit", iconOnly: true, label: uiText.text("workbench.acceptance.edit-requirement"), attrs: { "data-acceptance-edit": "", ...disabled } });
  const mayRestore = !ui.busy && !ui.adding && !ui.returning && !ui.editing && !ui.attaching;
  const history = item.history.map(entry => historyLine(entry, item.history, mayRestore && entry.type === "requirement" && entry.statement !== item.statement
    ? button("workbench.acceptance.restore-statement", "secondary", { "data-acceptance-restore": String(entry.requirement_version) }) : "")).join("");
  const notice = mayRestore && item.history.some(entry => entry.type === "requirement" && entry.statement !== item.statement)
    ? `<p class="work-req-note">${escapeHtml(uiText.text("workbench.acceptance.restore-note"))}</p>` : "";
  const facts = [item.stands_on ? uiText.text("workbench.acceptance.checked-version", { version: item.stands_on }) : "", item.part ?? ""].filter(Boolean).join(" · ");
  return `<article class="work-req" data-requirement="${id}" data-requirement-version="${item.version}" data-carry-own${lead ? ' data-lead tabindex="-1"' : ""}>`
    + `<div class="work-req-head">${ring(at.ring)}<strong>${escapeHtml(item.statement)}</strong>${edit}</div>`
    + (delivered || at.ring !== "queued" || facts ? `<div class="work-req-meta">${at.badge}<span title="${escapeHtml(facts)}">${escapeHtml(facts)}</span></div>` : "")
    + (item.expected ? `<p class="work-req-note">${escapeHtml(uiText.text("workbench.acceptance.expected"))}<span class="work-req-observed">${escapeHtml(item.expected)}</span></p>` : "")
    + (item.check ? checkLine(item.check) : "") + (item.hands_on ? checkLine(item.hands_on) : "")
    + (at.why ? `<p class="work-req-why">${icon("circle-alert")}<span>${escapeHtml(at.why)}</span></p>` : "")
    + evidence(item.check) + evidence(item.hands_on) + attached(item, disabled) + actions
    + `<details class="work-req-history"><summary>${icon("history")}${escapeHtml(uiText.text("workbench.acceptance.history", { n: item.history.length }))}</summary>${notice}<ol>${history}</ol></details></article>`;
}

/** The three readings in one line: the run, what was verified, what the person accepted of what waits on them. */
export function renderAcceptanceSummary(view: AcceptanceView): string {
  const { counts } = view;
  return `<span>${escapeHtml(uiText.text(view.version === null ? "workbench.acceptance.run-not-delivered" : "workbench.acceptance.run-delivered"))}</span><span data-tone="${counts.verified === counts.total ? "ok" : "open"}">${escapeHtml(uiText.text("workbench.acceptance.verified-n", { n: counts.verified, total: counts.total }))}</span>`
    + `<span data-tone="${counts.accepted === counts.needs_person ? "ok" : "open"}">${escapeHtml(uiText.text("workbench.acceptance.accepted-n", { n: counts.accepted, total: counts.needs_person }))}</span>`;
}

/** On an event card: the summary and the way into the column. Nothing when the object has no requirements. */
export function renderAcceptanceOverview(view: AcceptanceView, key: string): string {
  if (!view.requirements.length) return "";
  const ref = view.review_reference ? ` data-review-reference="${escapeHtml(view.review_reference.id)}" data-review-version="${escapeHtml(view.review_reference.version)}"` : "";
  return `<section class="work-accept" data-acceptance-overview="${escapeHtml(key)}"${ref} aria-label="${escapeHtml(uiText.text("workbench.acceptance.title"))}"><p class="work-reqs-sum">${renderAcceptanceSummary(view)}</p>`
    + `<div class="work-card-actions">${renderButton({ variant: "secondary", size: "sm", icon: "list", label: uiText.text("workbench.acceptance.review-items"), attrs: { "data-acceptance-open": key } })}</div></section>`;
}

/** The person adds a requirement here: their own door, so it is taken before and after a delivery alike (PWA-146). */
function adding(ui: RequirementColumnUi): string {
  const disabled = ui.busy ? { disabled: "" } : {};
  if (ui.returning || ui.editing || ui.attaching && !ui.adding) return "";
  return ui.adding
    ? `<div class="work-req" data-acceptance-adding><textarea class="work-decision-note" data-acceptance-new rows="2" aria-label="${escapeHtml(uiText.text("workbench.acceptance.new-requirement"))}" placeholder="${escapeHtml(uiText.text("workbench.acceptance.new-requirement"))}"${ui.busy ? " disabled" : ""}></textarea>`
      + `<div class="work-card-actions">${renderButton({ variant: "primary", size: "sm", label: uiText.text("workbench.acceptance.save"), attrs: { "data-acceptance-new-send": "", ...disabled } })}${renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.acceptance.cancel"), attrs: { "data-acceptance-cancel": "", ...disabled } })}</div></div>`
    : `<div class="work-card-actions">${renderButton({ variant: "secondary", size: "sm", icon: "plus", label: uiText.text("workbench.acceptance.add-requirement"), attrs: { "data-acceptance-add": "", ...disabled } })}</div>`;
}

/** Inside the block beside the deliverable, whose title and close are the column's: one card per requirement, exactly one primary button (the first that waits on the person). */
export function renderRequirementColumn(view: AcceptanceView, ui: RequirementColumnUi): string {
  const lead = view.requirements.find(item => item.stands_on !== null && item.person === "pending" && item.recheck !== "returned")?.id;
  const moved = view.changes ? view.requirements.filter(item => view.changes!.touched.includes(item.id)).map(item => item.part ?? item.statement) : [];
  const ref = view.review_reference ? ` data-review-reference="${escapeHtml(view.review_reference.id)}" data-review-version="${escapeHtml(view.review_reference.version)}"` : "";
  // Keep a place for drawAcceptanceColumn to restore the person's draft if another window removed its row.
  const writing = ui.editing ?? ui.returning;
  const removed = writing && !view.requirements.some(item => item.id === writing);
  const unsubmitted = removed ? `<div class="work-req"><label>${escapeHtml(uiText.text("workbench.acceptance.draft-withdrawn"))}<textarea class="work-decision-note" data-acceptance-unsubmitted rows="2" readonly></textarea></label>`
    + renderButton({ variant: "secondary", size: "sm", label: uiText.text("workbench.acceptance.discard-draft"), attrs: { "data-acceptance-cancel": "" } }) + "</div>" : "";
  return (view.version === null ? "" : `<p class="work-reqs-version">${escapeHtml(uiText.text("workbench.acceptance.checked-version", { version: view.version }))}</p>`)
    + `<p class="work-reqs-sum"${ref}>${renderAcceptanceSummary(view)}</p>`
    + (ui.error ? `<p class="mw-alert mw-alert--danger" role="alert">${escapeHtml(ui.error)}</p>` : "")
    + unsubmitted
    + `<div class="work-reqs-list"${ui.busy ? ' aria-busy="true"' : ""}>${view.requirements.map(item => card(item, item.id === lead, ui, view.version !== null)).join("")}</div>`
    + adding(ui)
    + (view.changes ? `<p class="work-reqs-round"><strong>${escapeHtml(uiText.text("workbench.acceptance.round-changes"))}</strong>${moved.length ? uiText("workbench.acceptance.round-touched", { n: moved.length, items: listArg(moved) }) : uiText("workbench.acceptance.round-unchanged")}${view.changes.summary ? ` ${escapeHtml(view.changes.summary)}` : ""}</p>` : "");
}
