import type { MwMaterialsTrackOptions, MwScopeDeltaItem, MwMaterialIssueRowOptions } from "@molis-ai/molis-work-plugin-sdk/ui";
import { collapsible, esc, fileRow, glyph, note, recParts, size, status, toggles } from "./parts.js";
import { directory, included, sourceIcons, sourceName, type Sources } from "./selection.js";
import type { Selection, Page } from "./state.js";
import type { Source } from "./types.js";

export function issues(s: Source) {
  return s.issues?.length
    ? '<details class="mw-collapsible cx-issues"><summary>' +
        globalThis.t("workbench.context-onboarding.items-not-read-count", { n: s.issues.length }) +
        '</summary><div class="mw-collapsible__body">' +
        s.issues.map((i) => "<p>" + esc(i.path) + " · " + esc(i.reason) + "</p>").join("") +
        "</div></details>"
    : "";
}

/** Verification, held files, changes since the last pass and recovery guidance. */
export function createRecovery(selection: Selection, page: Page, { ready, docState, sourceStatus }: Sources) {
  const { picked, grants } = selection;
  function receipts() {
    const journey = selection.journey!;
    return (
      '<ul class="mw-file-list is-receipts">' +
      picked()
        .map((s) => {
          const heldN = s.held_secrets?.length || 0;
          const state = docState(s),
            label = s.error
              ? globalThis.t.text("workbench.context-onboarding.not-read")
              : heldN && !s.references?.length
                ? globalThis.t.text("workbench.context-onboarding.secret-awaiting-choice")
                : s.references
                  ? globalThis.t.text("workbench.context-onboarding.read")
                  : journey.phase === "reading"
                    ? globalThis.t.text("workbench.context-onboarding.waiting")
                    : sourceStatus(s);
          const detail =
            s.error ||
            (s.references
              ? globalThis.t.text("workbench.context-onboarding.n-n-saved", { n: s.references.length }) +
                (s.skipped ? " · " + globalThis.t.text("workbench.context-onboarding.n-skipped", { n: s.skipped }) : "") +
                (heldN ? " · " + globalThis.t.text("workbench.context-onboarding.n-held-secret", { n: heldN }) : "")
              : s.reading
                ? globalThis.t.text("workbench.context-onboarding.k-n", { k: Math.min(s.reading.done + 1, s.reading.total), n: s.reading.total })
                : "");
          return fileRow({
            name: sourceName(s.kind),
            chip: '<span class="mw-file-kind" data-slot="file-kind">' + glyph(sourceIcons[s.kind]) + "</span>",
            size: detail,
            state: status(
              label,
              state === "done" ? "done" : state === "failed" ? "blocked" : heldN ? "attention" : "idle",
              null,
              state === "done" || state === "failed" ? state : journey.phase === "reading" ? "waiting" : state === "ready" ? "ready" : "idle",
            ),
          });
        })
        .join("") +
      "</ul>" +
      picked().map(issues).join("")
    );
  }
  function mrTrack(step: number, stopAt: number, isErr: boolean, label: string, tone: MwMaterialsTrackOptions["tone"]) {
    const ariaLabel = stopAt
      ? globalThis.t.text("workbench.context-onboarding.mr-track-stopped-aria", { step, stop: stopAt, state: label })
      : globalThis.t.text("workbench.context-onboarding.mr-track-aria", { step, state: label });
    return recParts.renderMaterialsTrack({
      step,
      ...(stopAt ? { stopAt } : {}),
      ...(isErr ? { error: true } : {}),
      label,
      tone: tone || "idle",
      ariaLabel,
    });
  }
  function verificationPanel() {
    const journey = selection.journey!;
    const srcs = picked();
    const hasData = srcs.some((s) => s.references?.length || s.issues?.length || s.held_secrets?.length || s.error || s.metadata?.skipped);
    if (!hasData) return "";
    let discovered = 0,
      selectedCount = 0;
    const heldRows = [],
      issueRows = [],
      refRows = [],
      ruleNames = new Set<string>();
    let skippedIgnored = 0,
      skippedSecret = 0,
      skippedUnreadable = 0;
    for (const s of srcs) {
      const m = s.metadata;
      if (m) {
        discovered += m.total_entries || (m.files?.length || 0) + (m.skipped || 0);
        selectedCount += included(s).length;
        skippedIgnored += m.skipped_reasons?.ignored || 0;
        skippedSecret += m.skipped_reasons?.secret || 0;
        skippedUnreadable += m.skipped_reasons?.unreadable || 0;
        for (const r of m.ignored_rules || []) ruleNames.add(r);
      } else {
        const c = (s.references?.length || 0) + (s.issues?.length || 0) + (s.held_secrets?.length || 0) || (ready(s) ? 1 : 0);
        discovered += c;
        selectedCount += c;
      }
      for (const h of s.held_secrets || []) heldRows.push({ s, h });
      for (const iss of s.issues || []) issueRows.push({ s, iss });
      if (s.error && !s.issues?.length) issueRows.push({ s, iss: { path: sourceName(s.kind), reason: s.error, sourceError: true } });
      for (const r of s.references || []) refRows.push({ s, r });
    }
    const nonDupRefs = refRows.filter((x) => !x.r.duplicate_of);
    const readCount = nonDupRefs.length;
    const usedCount = journey.summary ? nonDupRefs.filter((x) => x.r.used_in_summary).length : 0;
    const projectCount = journey.phase === "complete" ? nonDupRefs.filter((x) => x.r.adopted).length : "—";
    const funnel = recParts.renderMaterialsFunnel(
      [
        { label: globalThis.t.text("workbench.context-onboarding.mr-step-discovered"), value: discovered },
        { label: globalThis.t.text("workbench.context-onboarding.mr-step-selected"), value: selectedCount },
        { label: globalThis.t.text("workbench.context-onboarding.mr-step-read"), value: readCount },
        { label: globalThis.t.text("workbench.context-onboarding.mr-step-used"), value: journey.summary ? usedCount : "—" },
        { label: globalThis.t.text("workbench.context-onboarding.mr-step-adopted"), value: projectCount },
      ],
      globalThis.t.text("workbench.context-onboarding.mr-funnel-label"),
    );
    const attentionCount = heldRows.length + issueRows.length;
    const unusedRows = refRows.filter((x) => x.r.duplicate_of || (journey.summary && !x.r.used_in_summary));
    const filterBar =
      '<div class="ob-mr-bar">' +
      toggles(globalThis.t.text("workbench.context-onboarding.mr-filter-label"), [
        {
          label: globalThis.t.text("workbench.context-onboarding.mr-filter-all", { n: heldRows.length + issueRows.length + refRows.length }),
          current: page.mrFilter === "all",
          attrs: { "data-mr-filter": "all" },
        },
        {
          label: globalThis.t.text("workbench.context-onboarding.mr-filter-attention", { n: attentionCount }),
          current: page.mrFilter === "attention",
          attrs: { "data-mr-filter": "attention" },
        },
        {
          label: globalThis.t.text("workbench.context-onboarding.mr-filter-unused", { n: unusedRows.length }),
          current: page.mrFilter === "unused",
          attrs: { "data-mr-filter": "unused" },
        },
      ]) +
      "</div>";
    const items = [];
    if (page.mrFilter === "all" || page.mrFilter === "attention") {
      for (const { s, h } of heldRows) {
        const namesList = h.preview_names;
        const vars = namesList?.length ? namesList.join(", ") : globalThis.t.text("workbench.context-onboarding.mr-secret-content");
        items.push(
          fileRow({
            cls: "is-issue",
            name: h.path,
            size: sourceName(s.kind) + " · " + size(h.size_bytes || 0),
            state: mrTrack(2, 3, false, globalThis.t.text("workbench.context-onboarding.secret-awaiting-choice"), "attention"),
          }) +
            recParts.renderMaterialIssueRow({
              reason: globalThis.t.text("workbench.context-onboarding.mr-secret-why", { vars }),
              actions: [
                {
                  variant: "secondary",
                  size: "sm",
                  label: globalThis.t.text("workbench.context-onboarding.secret-strip"),
                  attrs: { "data-secret-key": h.key, "data-secret-decision": "strip" },
                },
                {
                  variant: "ghost",
                  size: "sm",
                  label: globalThis.t.text("workbench.context-onboarding.secret-exclude"),
                  attrs: { "data-secret-key": h.key, "data-secret-decision": "exclude" },
                },
                {
                  variant: "ghost",
                  size: "sm",
                  label: globalThis.t.text("workbench.context-onboarding.secret-raw"),
                  attrs: { "data-secret-key": h.key, "data-secret-decision": "raw" },
                },
              ],
            }),
        );
      }
      for (const { s, iss } of issueRows) {
        const reauth = directory(s) && grants[s.kind]?.state === "unavailable";
        const act: NonNullable<MwMaterialIssueRowOptions["actions"]>[number] = reauth
          ? {
              variant: "secondary",
              size: "sm",
              label: globalThis.t.text("workbench.context-onboarding.choose-authorize"),
              attrs: { "data-authorize": s.kind },
            }
          : {
              variant: "ghost",
              size: "sm",
              label: globalThis.t.text("workbench.context-onboarding.adjust-sources"),
              attrs: { "data-action": "restart" },
            };
        items.push(
          fileRow({
            cls: "is-issue",
            name: iss.path,
            size: sourceName(s.kind),
            state: mrTrack(2, 3, true, globalThis.t.text("workbench.context-onboarding.not-read"), "blocked"),
            detail: {
              label: globalThis.t.text("workbench.context-onboarding.details"),
              attrs: { "data-detail-kind": "issue", "data-detail-source": s.kind, "data-detail-issue": iss.path },
            },
          }) + recParts.renderMaterialIssueRow({ reason: iss.reason, error: true, actions: [act] }),
        );
      }
    }
    const shownRefs = page.mrFilter === "attention" ? [] : page.mrFilter === "unused" ? unusedRows : refRows;
    for (const { s, r } of shownRefs) {
      const dup = Boolean(r.duplicate_of);
      const step = dup ? 3 : journey.phase === "complete" && r.adopted ? 5 : journey.summary && r.used_in_summary ? 4 : 3;
      const stopAt = dup ? 4 : !dup && journey.summary && !r.used_in_summary ? 4 : 0;
      const noteParts = [sourceName(s.kind), size(r.original?.size_bytes || r.text?.bytes || 0)];
      if (r.recognized_by_content) noteParts.push(globalThis.t.text("workbench.context-onboarding.mr-by-content"));
      if (r.secret_mode === "strip") noteParts.push(globalThis.t.text("workbench.context-onboarding.mr-secret-stripped"));
      if (r.duplicate_of) noteParts.push(globalThis.t.text("workbench.context-onboarding.mr-duplicate-of", { path: r.duplicate_of }));
      const stLabel = dup
        ? globalThis.t.text("workbench.context-onboarding.mr-duplicate")
        : r.secret_mode === "strip"
          ? globalThis.t.text("workbench.context-onboarding.mr-secret-stripped")
          : r.recognized_by_content
            ? globalThis.t.text("workbench.context-onboarding.mr-by-content")
            : journey.summary && r.used_in_summary
              ? globalThis.t.text("workbench.context-onboarding.mr-used")
              : globalThis.t.text("workbench.context-onboarding.read");
      items.push(
        fileRow({
          name: r.path || r.title,
          size: noteParts.join(" · "),
          state: mrTrack(step, stopAt, false, stLabel, dup ? "quiet" : "done"),
          detail: {
            label: globalThis.t.text("workbench.context-onboarding.details"),
            attrs: { "data-detail-kind": "ref", "data-detail-ref": r.label },
          },
        }),
      );
    }
    const ruleSummary =
      skippedIgnored + skippedSecret + skippedUnreadable > 0
        ? collapsible(
            globalThis.t.text("workbench.context-onboarding.mr-skipped-summary", { n: skippedIgnored + skippedSecret + skippedUnreadable }),
            '<p class="cx-source-meta">' +
              [
                skippedIgnored
                  ? globalThis.t.text("workbench.context-onboarding.mr-skipped-ignored", {
                      n: skippedIgnored,
                      rules: [...ruleNames].join(", ") || "node_modules, .git, dist",
                    })
                  : "",
                skippedSecret ? globalThis.t.text("workbench.context-onboarding.mr-skipped-secret", { n: skippedSecret }) : "",
                skippedUnreadable ? globalThis.t.text("workbench.context-onboarding.mr-skipped-binary", { n: skippedUnreadable }) : "",
              ]
                .filter(Boolean)
                .map(esc)
                .join(" · ") +
              "</p>",
          )
        : "";
    const listBox = items.length ? '<div class="ob-mr-box"><ul class="mw-file-list ob-mr-list">' + items.join("") + "</ul></div>" : "";
    return '<div class="ob-mr" data-slot="materials-verification">' + funnel + filterBar + listBox + ruleSummary + "</div>";
  }
  function scopeDeltaCard() {
    const journey = selection.journey!;
    const d = journey.scope_delta;
    const modelChanged = Boolean(journey.model && selection.config.model && journey.model !== selection.config.model);
    if (!d && !(modelChanged && (journey.last_read_paths?.length || journey.stale_summary))) return "";
    const rows: MwScopeDeltaItem[] = [];
    if (d?.added_count)
      rows.push({
        kind: "add",
        glyph: "plus",
        title: globalThis.t.text("workbench.context-onboarding.delta-added", { n: d.added_count }),
        detail: (d.added || []).slice(0, 3).join(", "),
      });
    if (d?.removed_count)
      rows.push({
        kind: "rem",
        glyph: "x",
        title: globalThis.t.text("workbench.context-onboarding.delta-removed", { n: d.removed_count }),
        detail: (d.removed || []).slice(0, 3).join(", "),
      });
    const reused = d ? d.reused : journey.last_read_paths?.length || 0;
    if (reused > 0)
      rows.push({
        kind: "keep",
        glyph: "check",
        title: globalThis.t.text("workbench.context-onboarding.delta-reused", { n: reused }),
        detail: globalThis.t.text("workbench.context-onboarding.delta-no-reread"),
      });
    if (modelChanged)
      rows.push({
        kind: "redo",
        glyph: "refresh",
        title: globalThis.t.text("workbench.context-onboarding.delta-model-changed", { model: selection.config.model! }),
        detail: globalThis.t.text("workbench.context-onboarding.delta-summary-redone"),
      });
    else if (d && (d.added_count || d.removed_count))
      rows.push({ kind: "redo", glyph: "refresh", title: globalThis.t.text("workbench.context-onboarding.delta-summary-redone") });
    if (!rows.length) return "";
    return recParts.renderScopeDeltaCard({ title: globalThis.t.text("workbench.context-onboarding.delta-title"), items: rows });
  }
  function staleSummaryCard() {
    const journey = selection.journey!;
    const st = journey.stale_summary;
    if (!st || journey.summary) return "";
    const plain = String(st.body || "")
      .replace(/\[S\d+\]/g, "")
      .replace(/[#*]/g, "")
      .trim();
    const excerpt = plain.length > 180 ? plain.slice(0, 179) + "…" : plain;
    return (
      '<aside class="ob-stale" data-slot="stale-summary"><div class="ob-stale__head"><strong>' +
      esc(st.title) +
      "</strong>" +
      status(globalThis.t.text("workbench.context-onboarding.stale-summary-badge"), "quiet", null) +
      "</div>" +
      (st.truncated ? note(globalThis.t.text("workbench.context-onboarding.summary-truncated"), "circle-alert", "warning") : "") +
      "<p>" +
      esc(excerpt) +
      "</p><p>" +
      esc(globalThis.t.text("workbench.context-onboarding.stale-summary-note")) +
      "</p></aside>"
    );
  }
  function lateNotice() {
    const l = selection.journey!.late_ignored;
    if (!l) return "";
    return (
      '<div class="ob-notice" data-slot="late-ignored">' +
      glyph("clock") +
      "<span>" +
      esc(
        globalThis.t.text("workbench.context-onboarding.late-result-ignored", {
          model: l.model || globalThis.t.text("workbench.context-onboarding.previous-model"),
        }),
      ) +
      "</span></div>"
    );
  }
  function failureGuidance() {
    const journey = selection.journey!;
    if (journey.phase !== "failed" || journey.needs_model || !journey.failure_kind) return "";
    const k = journey.failure_kind;
    const msg =
      k === "auth"
        ? globalThis.t.text("workbench.context-onboarding.fail-guide-auth")
        : k === "rate_limit"
          ? globalThis.t.text("workbench.context-onboarding.fail-guide-rate-limit")
          : k === "timeout"
            ? globalThis.t.text("workbench.context-onboarding.fail-guide-timeout")
            : k === "connection"
              ? globalThis.t.text("workbench.context-onboarding.fail-guide-connection")
              : k === "context_limit"
                ? globalThis.t.text("workbench.context-onboarding.fail-guide-context-limit")
                : k === "invalid_output"
                  ? globalThis.t.text("workbench.context-onboarding.fail-guide-invalid-output")
                  : "";
    return msg ? note(msg, "circle-alert", "warning") : "";
  }

  return { verificationPanel, receipts, scopeDeltaCard, staleSummaryCard, lateNotice, failureGuidance };
}
export type Recovery = ReturnType<typeof createRecovery>;
