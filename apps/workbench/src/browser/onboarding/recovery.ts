import type { MwMaterialIssueRowOptions, MwMaterialsTrackOptions, MwScopeDeltaItem } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  amount,
  barStatus,
  btn,
  collapsible,
  errorLine,
  esc,
  fileRow,
  glyph,
  note,
  primary,
  progressBar,
  question,
  recParts,
  secondary,
  size,
  stageHead,
  status,
  toggles,
  type Steps,
} from "./parts.js";
import { directory, included, sourceIcons, sourceName, type Sources } from "./selection.js";
import type { Journey, Page, Reference, Selection, Source, Timing } from "./state.js";

export function issues(s: Source) {
  return s.issues?.length
    ? '<details class="mw-collapsible cx-issues"><summary>' +
        globalThis.t("workbench.context-onboarding.items-not-read-count", { n: s.issues.length }) +
        '</summary><div class="mw-collapsible__body">' +
        s.issues.map((i) => "<p>" + esc(i.path) + " · " + esc(i.reason) + "</p>").join("") +
        "</div></details>"
    : "";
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

function renderReceipts(selection: Selection, { docState, sourceStatus }: Sources) {
  const journey = selection.journey!;
  return (
    '<ul class="mw-file-list is-receipts">' +
    selection
      .picked()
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
    selection.picked().map(issues).join("")
  );
}

function renderHeldItem(s: Source, h: NonNullable<Source["held_secrets"]>[number]) {
  const vars = h.preview_names?.length
    ? globalThis.format.list.text(h.preview_names)
    : globalThis.t.text("workbench.context-onboarding.mr-secret-content");
  return (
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
      ],
    })
  );
}

function renderIssueItem(grants: Selection["grants"], s: Source, iss: { path: string; reason: string }) {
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
  return (
    fileRow({
      cls: "is-issue",
      name: iss.path,
      size: sourceName(s.kind),
      state: mrTrack(2, 3, true, globalThis.t.text("workbench.context-onboarding.not-read"), "blocked"),
      detail: {
        label: globalThis.t.text("workbench.context-onboarding.details"),
        attrs: { "data-detail-kind": "issue", "data-detail-source": s.kind, "data-detail-issue": iss.path },
      },
    }) + recParts.renderMaterialIssueRow({ reason: iss.reason, error: true, actions: [act] })
  );
}

function renderRefItem(journey: Journey, s: Source, r: Reference) {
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
  return fileRow({
    name: r.path || r.title,
    size: noteParts.join(" · "),
    state: mrTrack(step, stopAt, false, stLabel, dup ? "quiet" : "done"),
    detail: {
      label: globalThis.t.text("workbench.context-onboarding.details"),
      attrs: { "data-detail-kind": "ref", "data-detail-ref": r.label },
    },
  });
}

function renderVerificationPanel(selection: Selection, page: Page, ready: Sources["ready"]) {
  const journey = selection.journey!;
  const srcs = selection.picked();
  if (!srcs.some((s) => s.references?.length || s.issues?.length || s.held_secrets?.length || s.error || s.metadata?.skipped)) return "";
  let discovered = 0,
    selectedCount = 0,
    skippedIgnored = 0,
    skippedSecret = 0,
    skippedUnreadable = 0;
  const heldRows: { s: Source; h: NonNullable<Source["held_secrets"]>[number] }[] = [];
  const issueRows: { s: Source; iss: { path: string; reason: string; sourceError?: boolean } }[] = [];
  const refRows: { s: Source; r: Reference }[] = [];
  const ruleNames = new Set<string>();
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
  const usedCount = journey.summary ? nonDupRefs.filter((x) => x.r.used_in_summary).length : 0;
  const funnel = recParts.renderMaterialsFunnel(
    [
      { label: globalThis.t.text("workbench.context-onboarding.mr-step-discovered"), value: discovered },
      { label: globalThis.t.text("workbench.context-onboarding.mr-step-selected"), value: selectedCount },
      { label: globalThis.t.text("workbench.context-onboarding.mr-step-read"), value: nonDupRefs.length },
      { label: globalThis.t.text("workbench.context-onboarding.mr-step-used"), value: journey.summary ? usedCount : "—" },
      {
        label: globalThis.t.text("workbench.context-onboarding.mr-step-adopted"),
        value: journey.phase === "complete" ? nonDupRefs.filter((x) => x.r.adopted).length : "—",
      },
    ],
    globalThis.t.text("workbench.context-onboarding.mr-funnel-label"),
  );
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
        label: globalThis.t.text("workbench.context-onboarding.mr-filter-attention", { n: heldRows.length + issueRows.length }),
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
  const items: string[] = [];
  if (page.mrFilter === "all" || page.mrFilter === "attention") {
    for (const { s, h } of heldRows) items.push(renderHeldItem(s, h));
    for (const { s, iss } of issueRows) items.push(renderIssueItem(selection.grants, s, iss));
  }
  const shownRefs = page.mrFilter === "attention" ? [] : page.mrFilter === "unused" ? unusedRows : refRows;
  for (const { s, r } of shownRefs) items.push(renderRefItem(journey, s, r));
  const totalSkipped = skippedIgnored + skippedSecret + skippedUnreadable;
  const ruleSummary = totalSkipped
    ? collapsible(
        globalThis.t.text("workbench.context-onboarding.mr-skipped-summary", { n: totalSkipped }),
        '<p class="cx-source-meta">' +
          [
            skippedIgnored
              ? globalThis.t.text("workbench.context-onboarding.mr-skipped-ignored", {
                  n: skippedIgnored,
                  rules: ruleNames.size ? globalThis.format.list.text([...ruleNames]) : globalThis.format.list.text(["node_modules", ".git", "dist"]),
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

function renderScopeDeltaCard(selection: Selection) {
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
      detail: (d.added || []).length ? globalThis.format.list.text((d.added || []).slice(0, 3)) : "",
    });
  if (d?.removed_count)
    rows.push({
      kind: "rem",
      glyph: "x",
      title: globalThis.t.text("workbench.context-onboarding.delta-removed", { n: d.removed_count }),
      detail: (d.removed || []).length ? globalThis.format.list.text((d.removed || []).slice(0, 3)) : "",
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
  return rows.length ? recParts.renderScopeDeltaCard({ title: globalThis.t.text("workbench.context-onboarding.delta-title"), items: rows }) : "";
}

function renderStaleSummaryCard(selection: Selection) {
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

function renderLateNotice(selection: Selection) {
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

function renderFailureGuidance(selection: Selection) {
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

/** Verification, held files, changes since the last pass and recovery guidance. */
export function createRecovery(selection: Selection, page: Page, sources: Sources) {
  return {
    verificationPanel: () => renderVerificationPanel(selection, page, sources.ready),
    receipts: () => renderReceipts(selection, sources),
    scopeDeltaCard: () => renderScopeDeltaCard(selection),
    staleSummaryCard: () => renderStaleSummaryCard(selection),
    lateNotice: () => renderLateNotice(selection),
    failureGuidance: () => renderFailureGuidance(selection),
  };
}
export type Recovery = ReturnType<typeof createRecovery>;

// How long the rest of a phase may take, from the calls it has made: said once one has finished, never guessed before.
const remaining = (left: number, timing: Timing) => {
  if (!timing?.calls) return globalThis.t.text("workbench.context-onboarding.estimating-time-left");
  const minutes = Math.ceil((left * timing.ms) / timing.calls / 60000);
  return minutes <= 1
    ? globalThis.t.text("workbench.context-onboarding.under-minute-left")
    : minutes < 60
      ? globalThis.t.text("workbench.context-onboarding.about-n-min-left", { n: minutes })
      : globalThis.t.text("workbench.context-onboarding.about-h-h-m-min-left", { h: Math.floor(minutes / 60), m: minutes % 60 });
};

type Phase = [string, string, string, [number, number, string] | null];

function renderMaterialsReadyStep(selection: Selection, error: Page["error"], { exitButton, stepsBar }: Steps, recovery: Recovery) {
  const { config } = selection;
  const { receipts, scopeDeltaCard, verificationPanel, staleSummaryCard, lateNotice } = recovery;
  return {
    kind: "onboard",
    view: "materials",
    step: "reading",
    left:
      question(
        globalThis.t.text("workbench.context-onboarding.materials-ready"),
        globalThis.t.text("workbench.context-onboarding.give-project-name-start-reading-writing-summary-can"),
      ) +
      errorLine(error) +
      scopeDeltaCard() +
      lateNotice() +
      note(
        config.model
          ? globalThis.t.text("workbench.context-onboarding.model-ready-for-summary")
          : globalThis.t.text("workbench.context-onboarding.connect-model-for-summary"),
        config.model ? "check" : "info",
      ) +
      '<p class="ob-quiet">' +
      (config.model
        ? ""
        : btn({
            variant: "link",
            size: "sm",
            label: globalThis.t.text("workbench.context-onboarding.connect-text-model"),
            attrs: { "data-action": "model" },
          }) + " ") +
      btn({
        variant: config.model ? "secondary" : "ghost",
        size: "sm",
        label: globalThis.t.text(
          config.model ? "workbench.context-onboarding.continue-2" : "workbench.context-onboarding.continue-after-connecting",
        ),
        attrs: { "data-action": "retry" },
      }) +
      "</p>",
    right: stageHead(globalThis.t.text("workbench.context-onboarding.materials-read"), "") + receipts() + verificationPanel() + staleSummaryCard(),
    bar: {
      start: exitButton() + stepsBar("reading"),
      center: barStatus({
        glyph: "check",
        title: globalThis.t.text("workbench.context-onboarding.materials-ready"),
        caption: globalThis.t.text("workbench.context-onboarding.originals-kept-device"),
      }),
      end:
        secondary("workbench.context-onboarding.adjust-sources", "restart") +
        primary("workbench.context-onboarding.save-materials-start", "materials-only"),
    },
  };
}

function buildReadingPhases(
  journey: Journey,
  pickedCount: number,
  done: number,
  files: { done: number; total: number },
  bytes: { done: number; total: number } | null,
  reading: boolean,
): Phase[] {
  const synthesis = journey.synthesis,
    todo = journey.drafts && journey.drafts.status !== "none" ? journey.drafts : null;
  // Reading goes by bytes; the summary and the todo drafts by their calls, with what is left timed by the calls done (2026-10-22).
  const summing = done >= pickedCount && reading,
    calls = synthesis?.batches;
  return [
    [
      globalThis.t.text("workbench.context-onboarding.reading-materials-2"),
      (files.total
        ? globalThis.t.text("workbench.context-onboarding.done-total-total", { done: files.done, total: files.total })
        : globalThis.t.text("workbench.context-onboarding.done-total-total", { done, total: pickedCount })) +
        (bytes ? " · " + amount(Math.min(bytes.done, bytes.total)) + " / " + amount(bytes.total) : ""),
      done >= pickedCount ? "done" : "progress",
      null,
    ],
    [
      globalThis.t.text("workbench.context-onboarding.sorting-materials"),
      (synthesis && synthesis.total > 1
        ? globalThis.t.text("workbench.context-onboarding.batch-k-n", {
            n: synthesis.total,
            k: Math.min(synthesis.completed + 1, synthesis.total),
          })
        : globalThis.t.text("workbench.context-onboarding.background-progress-timeline")) +
        (summing && calls?.all ? " · " + remaining(calls.all - calls.done, synthesis!.timing) : ""),
      summing ? "progress" : "idle",
      calls && calls.all > 1 ? [calls.done, calls.all, globalThis.t.text("workbench.context-onboarding.summary-progress")] : null,
    ],
    ...(todo && todo.total > 1
      ? [
          [
            globalThis.t.text("workbench.context-onboarding.drafts-heading"),
            (todo.status === "pending"
              ? globalThis.t.text("workbench.context-onboarding.drafting-batch", {
                  n: todo.total,
                  k: Math.min(todo.batches.length + 1, todo.total),
                })
              : globalThis.t.text("workbench.context-onboarding.done-total-total-2", { done: todo.batches.length, total: todo.total })) +
              (todo.status === "pending" && reading ? " · " + remaining(todo.total - todo.batches.length, todo.timing) : ""),
            todo.status === "ready" ? "done" : todo.status === "pending" && reading ? "progress" : "idle",
            [todo.batches.length, todo.total, globalThis.t.text("workbench.context-onboarding.draft-progress")],
          ] as Phase,
        ]
      : []),
  ];
}

function renderReadingLeft(
  selection: Selection,
  error: Page["error"],
  recovery: Recovery,
  heading: string,
  phases: Phase[],
  files: { done: number; total: number },
  reading: boolean,
  failed: boolean,
) {
  const journey = selection.journey!;
  const queuedHint =
    reading && (files.total > 1 || (journey.synthesis && journey.synthesis.total > 1))
      ? note(
          globalThis.t.text(
            files.done < files.total
              ? "workbench.context-onboarding.that-s-lot-material-read-one-file-time"
              : "workbench.context-onboarding.can-leave-page-pick-up-where-left-off",
          ),
          "clock",
        )
      : "";
  const phaseActions = reading
    ? '<div class="ob-cfg-actions">' +
      btn({
        variant: "secondary",
        size: "sm",
        label: globalThis.t.text("workbench.context-onboarding.stop-and-adjust-scope"),
        attrs: { "data-action": "restart" },
      }) +
      "</div>"
    : failed
      ? '<div class="ob-cfg-actions">' +
        btn({
          variant: "secondary",
          size: "sm",
          label: globalThis.t.text("workbench.context-onboarding.back-list-adjust-range"),
          attrs: { "data-action": "restart" },
        }) +
        (selection.picked().some((s) => s.references?.length)
          ? btn({
              variant: "secondary",
              size: "sm",
              label: globalThis.t.text("workbench.context-onboarding.bring-materials-start"),
              attrs: { "data-action": "materials-only" },
            })
          : "") +
        "</div>"
      : "";
  return (
    question(
      heading,
      globalThis.t.text(
        reading
          ? "workbench.context-onboarding.can-leave-pick-up-organizing-later"
          : "workbench.context-onboarding.after-fixing-connection-model-settings-can-finish",
      ),
    ) +
    '<ol class="ob-phases" role="list">' +
    phases
      .map(
        ([name, sub, tone, bar]) =>
          '<li class="ob-phase is-' +
          tone +
          '"><span class="ob-phase__mark" data-mw-state="' +
          (tone === "done" ? "done" : tone === "progress" ? (reading ? "running" : failed ? "failed" : "doing") : "idle") +
          '"></span><span class="ob-phase__text"><strong>' +
          name +
          "</strong><small>" +
          esc(sub) +
          "</small>" +
          (bar ? progressBar(bar[0], bar[1], bar[2]) : "") +
          "</span></li>",
      )
      .join("") +
    "</ol>" +
    (journey.synthesis
      ? note(
          globalThis.t.text("workbench.context-onboarding.batches") +
            " · " +
            globalThis.t.text("workbench.context-onboarding.round-n", { n: journey.synthesis.stage }) +
            " · " +
            journey.synthesis.completed +
            " / " +
            journey.synthesis.total,
          "info",
        )
      : "") +
    recovery.scopeDeltaCard() +
    recovery.lateNotice() +
    queuedHint +
    errorLine(journey.error || error) +
    recovery.failureGuidance() +
    phaseActions +
    note(globalThis.t.text("workbench.context-onboarding.only-what-just-selected-read"), "shield")
  );
}

export function readingView(selection: Selection, { error, busy }: Page, steps: Steps, recovery: Recovery) {
  const { picked, config } = selection,
    journey = selection.journey!;
  const done = picked().filter((s) => s.references || s.error).length,
    total = Math.max(1, picked().length);
  if (journey.phase === "failed" && journey.needs_model && picked().some((s) => s.references?.length || s.held_secrets?.length))
    return renderMaterialsReadyStep(selection, error, steps, recovery);
  const reading = journey.phase === "reading",
    failed = journey.phase === "failed";
  const heading = globalThis.t.text(
    reading
      ? done === picked().length
        ? "workbench.context-onboarding.tracing-how-work-fits-together"
        : "workbench.context-onboarding.reading-materials"
      : "workbench.context-onboarding.materials-kept",
  );
  // Files, not sources: each source is read file by file, and its checkpoint says how far it has come.
  const files = picked().reduce(
    (n, s) => ({
      done: n.done + (s.references ? s.references.length + (s.issues?.length || 0) + (s.held_secrets?.length || 0) : s.reading?.done || 0),
      total: n.total + (s.references ? s.references.length + (s.issues?.length || 0) + (s.held_secrets?.length || 0) : s.reading?.total || 0),
    }),
    { done: 0, total: 0 },
  );
  const bytes = journey.reading_bytes?.total ? journey.reading_bytes : null;
  const phases = buildReadingPhases(journey, picked().length, done, files, bytes, reading);
  return {
    kind: "onboard",
    view: "reading",
    step: "reading",
    left: renderReadingLeft(selection, error, recovery, heading, phases, files, reading, failed),
    right:
      stageHead(
        globalThis.t.text("workbench.context-onboarding.reading-materials-2"),
        files.total
          ? globalThis.t.text("workbench.context-onboarding.done-total-total", { done: "<b>" + files.done + "</b>", total: files.total })
          : globalThis.t.text("workbench.context-onboarding.done-total-total", { done: "<b>" + done + "</b>", total: picked().length }),
      ) +
      (bytes
        ? progressBar(Math.min(bytes.done, bytes.total), bytes.total, globalThis.t.text("workbench.context-onboarding.reading-progress"))
        : files.total
          ? progressBar(files.done, files.total, globalThis.t.text("workbench.context-onboarding.reading-progress"))
          : progressBar(done, total, globalThis.t.text("workbench.context-onboarding.reading-progress"))) +
      recovery.receipts() +
      recovery.verificationPanel() +
      recovery.staleSummaryCard(),
    bar: {
      start: steps.exitButton() + steps.stepsBar("reading"),
      center: barStatus({
        spin: reading,
        glyph: "alert",
        title: heading,
        caption: globalThis.t.text(
          reading ? "workbench.context-onboarding.can-leave-pick-up-organizing-later-2" : "workbench.context-onboarding.materials-kept",
        ),
      }),
      end: failed
        ? btn({
            variant: "secondary",
            size: "lg",
            label: globalThis.t.text(config.model ? "workbench.context-onboarding.change" : "workbench.context-onboarding.connect-text-model"),
            attrs: { "data-action": "model" },
          }) + primary("workbench.context-onboarding.continue-2", "retry", { disabled: busy })
        : btn({
            variant: "primary",
            size: "lg",
            icon: "clock",
            label: globalThis.t.text("workbench.context-onboarding.sorting"),
            disabled: true,
          }),
    },
  };
}
