import type { ExternalSessionEntry, ExternalSessionRow } from "@molis-ai/molis-work-contracts/services/sessions";
import { renderTranscript, type MwTranscriptEntry } from "@molis-ai/molis-work-design-system/session-sources";
import { escapeHtml as esc, icon, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Config, Journey, Reference, Taker } from "../onboarding/state.js";
import { formatActivityTime, supportsHistory, type PersonSessionHistoryOutput } from "./detail-view.js";
import { sessionMark, sessionName } from "./list-view.js";

const t = globalThis.t;
export type SessionConfig = Required<Pick<Config, "document_takers" | "ai_available" | "resume">> & { saved: { id: string } | null };
export interface SessionItem extends Pick<ExternalSessionEntry, "position" | "role" | "at"> {
  kind: "decision" | "next";
  label: string;
  quote: string;
  text: string;
  keep: boolean;
}
export type SessionNote = Omit<NonNullable<Journey["summary"]>, "references"> & {
  items: SessionItem[];
  references: (Pick<Reference, "title" | "label"> & { session_key: string })[];
  kept?: "structure_invalid" | "truncated";
};
export type SessionJourney = Omit<Journey, "summary"> & {
  session_keys: string[];
  summary: SessionNote | null;
  documents_taker?: string;
  failure?: { code: string };
};

export const button = (action: string, label: string, primary = false, disabled = false) =>
  renderButton({ label, size: "md", variant: primary ? "primary" : "secondary", disabled, attrs: { "data-organize": action } });

export function eligible(row: ExternalSessionRow, project: string) {
  const attr = row.attribution;
  return Boolean(project && row.session_key && attr.state !== "unfiled" && attr.project.project_id === project);
}

export const pickLabel = (count: number) => t.text("workbench.sessions.organize-start", { count });
export function pickChoices(rows: ExternalSessionRow[], selected: Set<string>) {
  return rows.map(row => {
    const readable = supportsHistory(row);
    return `<label class="mw-check-row so-pick">
      <input class="mw-check" type="checkbox" data-org="${esc(row.session_key)}"${selected.has(row.session_key) ? " checked" : readable ? "" : " disabled"}>
      ${sessionMark(row.tool)}<span>${esc(sessionName(row))}<small>${esc(row.tool.display_name)}${readable ? "" : " · " + t("workbench.sessions.error.history-unsupported")}</small></span>
      <time>${esc(formatActivityTime(row.last_activity_at))}</time></label>`;
  }).join("");
}

export function pickRows(rows: ExternalSessionRow[], selected: Set<string>, project: string, allowed: boolean, model: boolean) {
  return `<p class="so-hint">${t("workbench.sessions.organize-pick", { project })}</p>
    ${allowed ? "" : `<div class="so-allow"><div><strong>${t("workbench.sessions.organize-no-permit")}</strong>
      <p class="so-hint">${t("workbench.sessions.organize-scope", { project })}</p></div>${button("grant", t.text("workbench.sessions.organize-settings"))}</div>`}
    ${model ? "" : `<div class="so-allow"><a href="/settings/models" target="_blank" rel="noopener">${t("workbench.context-onboarding.connect-text-model")}</a>${button("refresh", t.text("common.control.retry"))}</div>`}
    <div data-org-list>${pickChoices(rows, selected)}</div>`;
}

function who(item: SessionItem) {
  switch (item.role) {
    case "you": return t.text("workbench.sessions.who-you");
    case "tool_step": return t.text("workbench.sessions.step-tool");
    case "tool": return t.text("workbench.sessions.organize-tool");
    case "note": return t.text("workbench.sessions.organize-note");
  }
}

function itemRow(note: SessionNote, item: SessionItem, index: number, editable: boolean) {
  const ref = note.references.find(r => r.label === item.label)!;
  const n = index + 1;
  const checkbox = editable ? `<label class="mw-check-row so-keep"><input class="mw-check" type="checkbox" data-keep="${index}" aria-label="${t("workbench.sessions.organize-keep", { n })}"${item.keep ? " checked" : ""}></label>` : "";
  const text = editable
    ? `<textarea rows="1" data-fit data-edit="${index}" aria-label="${t("workbench.sessions.organize-edit", { n })}">${esc(item.text)}</textarea>`
    : `<p class="so-content">${esc(item.text)}</p>`;
  return `<div class="so-item">${checkbox}<div>${text}
    <button type="button" class="mw-btn mw-btn--link mw-btn--sm so-cite" data-organize="proof" data-index="${index}">
      ${icon("evidence")}<span>${esc(ref.title)} · ${esc(who(item))} · ${esc(formatActivityTime(item.at) || t.text("workbench.sessions.organize-no-time"))}</span>${icon("chevron-right")}
    </button></div></div>`;
}

export function showNote(note: SessionNote, project: string, editable: boolean, takers: Taker[], receiver: string) {
  const sections = (["decision", "next"] as const).map(kind => {
    const rows = note.items.map((item, i) => item.kind === kind && (editable || item.keep) ? itemRow(note, item, i, editable) : "").join("");
    if (!rows) return "";
    const title = kind === "decision" ? t("workbench.sessions.organize-decisions") : t("workbench.sessions.organize-next");
    return `<section><h3>${title}</h3>${rows}</section>`;
  }).join("");
  if (!editable) return `<h3>${esc(note.title)}</h3>${sections}`;
  const picker = takers.length > 1 ? `<fieldset class="so-choose"><legend>${t("workbench.context-onboarding.documents-taker")}</legend>${takers.map(taker =>
    `<label class="mw-check-row"><input class="mw-radio" type="radio" name="documents-taker" value="${esc(taker.plugin_id)}"${receiver === taker.plugin_id ? " checked" : ""}>${esc(taker.name)}</label>`).join("")}</fieldset>` : "";
  return `<p class="so-hint">${t("workbench.sessions.organize-guide")}</p>
    <input class="mw-input" data-note-title value="${esc(note.title)}" aria-label="${t("workbench.sessions.organize-title")}" placeholder="${t("workbench.sessions.organize-title")}">
    ${sections}${picker}
    <p class="so-hint">${t("workbench.sessions.organize-impact", { project })}</p>
    ${takers.length ? "" : `<p role="alert">${t("workbench.sessions.organize-receiver-missing")}</p>`}
    <p class="so-hint" role="status" data-required hidden>${t("workbench.sessions.organize-required")}</p>
    <div role="alert" data-draft-error hidden><span>${t("workbench.sessions.organize-draft-error")}</span> ${button("draft", t.text("common.control.retry"))} ${button("close-unsaved", t.text("workbench.sessions.organize-close-unsaved"))}</div>`;
}

export function transcript(history: PersonSessionHistoryOutput, item: SessionItem) {
  const name = history.session.tool.display_name;
  const turn = history.entries.find(e => e.position === item.position);
  if (!turn || turn.role !== item.role || turn.at !== item.at || !turn.text.includes(item.quote)) {
    return `<p role="alert">${t("workbench.sessions.organize-source-changed")}</p>`;
  }
  const entries = history.entries.map((e): MwTranscriptEntry => {
    const focus = e === turn;
    if (e.role === "note") return { kind: "note", text: e.text };
    if (e.role === "tool_step") return { kind: "step", action: e.step?.name || t.text("workbench.sessions.step-tool"), object: e.text, focus };
    return { kind: e.role, text: e.text, time: formatActivityTime(e.at), focus };
  });
  return `<p class="so-hint">${esc(name)} · ${t("workbench.sessions.readonly-notice")}</p>
    ${history.read_state === "partial" ? `<p role="status">${t("workbench.sessions.partial-read")}</p>` : ""}
    ${renderTranscript({
      label: history.session.title || name, entries,
      you: { name: t.text("workbench.sessions.who-you"), mark: t.text("workbench.sessions.who-you-mark"), label: t.text("workbench.sessions.who-you") },
      tool: { name, mark: name.slice(0, 1).toUpperCase(), label: name },
    })}`;
}
