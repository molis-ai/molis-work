import type { OnboardingDraftBatch } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import type { SurfaceHomeText } from "@molis-ai/molis-work-design-system";
import { PLATFORM_TEXT_OWNER, SHARED_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import { api, type Requests } from "./api.js";
import { briefPreview } from "./blank-name.js";
import { barStatus, btn, collapsible, errorLine, esc, note, primary, primaryText, question, secondary, status, type Steps } from "./parts.js";
import { issues, type Recovery } from "./recovery.js";
import type { Selection, Page, Choices } from "./state.js";
import type { Handoff } from "./take.js";
import { names, type Render } from "./types.js";

/* ───────── Naming: what the project is, and what it starts with ───────── */
function markdown(text: string) {
  const out: string[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) {
      out.push("<p>" + paragraph.join("\n") + "</p>");
      paragraph = [];
    }
  };
  for (const line of esc(text).split("\n")) {
    const heading = /^#{1,3} (.+)$/.exec(line);
    if (heading) {
      flush();
      out.push("<h3>" + heading[1] + "</h3>");
    } else if (!line.trim()) flush();
    else paragraph.push(line);
  }
  flush();
  return out
    .join("")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(
      /\[S(\d+)\]/g,
      '<button class="cx-citation" data-cite="S$1" aria-label="' +
        globalThis.t.text("workbench.context-onboarding.view-source") +
        ' S$1">[S$1]</button>',
    );
}

export function createReview(
  selection: Selection,
  page: Page,
  choices: Choices,
  { exitButton, stepsBar }: Steps,
  { endpoint }: Requests,
  { lateNotice, verificationPanel }: Recovery,
  { takeChoice, documentsChoice }: Handoff,
  render: Render,
) {
  const { existing, picked } = selection;
  let draftWordsFor = "";
  // Drafts from the same materials, by the plugin that drafts them (contract-design §2.5): the person keeps what they want; only the selected items are submitted.
  // Each draft state uses the platform's status tone.
  const TONE: Record<string, [string, string]> = {
    answer: ["attention", "status-needs-you"],
    running: ["progress", "status-progress"],
    waiting: ["hold", "status-waiting"],
    idle: ["quiet", "status-todo"],
  };
  /** The drafting plugin's words for these drafts, read once for each set of batches (a grant from the journey's answer, never on every poll). */
  async function installDraftWords() {
    const journey = selection.journey;
    const d = journey?.drafts,
      at = d
        ? journey.id + ":" + d.plugin_id + ":" + d.batches.map((b) => b.batch_id + "@" + (b.snapshot ? b.snapshot.revision : "")).join(",")
        : "";
    if (!d || !d.plugin_id || !d.batches.length || at === draftWordsFor || !globalThis.molisWorkSurfaceText) return;
    draftWordsFor = at;
    try {
      const words = await api<{ surface_text: SurfaceHomeText[] }>(endpoint("words"));
      await globalThis.molisWorkSurfaceText.install("/api/ui/locales", words.surface_text || [], AbortSignal.timeout(30000));
      render();
    } catch {
      draftWordsFor = "";
    }
  }
  function drafts() {
    const d = selection.journey!.drafts;
    if (!d) return "";
    if (d.status === "none") return '<p class="mw-brief__quiet">' + globalThis.t.text("workbench.context-onboarding.no-plugin-drafts") + "</p>";
    // One list to confirm, however many batches the drafts were organized in; a batch not read back yet shows nothing of its own.
    const batches = (d.batches || []).map((b) => b.snapshot).filter((batch): batch is OnboardingDraftBatch => batch !== null),
      candidates = batches.flatMap((b) => b.candidates),
      referenceOnly = batches.reduce((n, b) => n + b.reference_only, 0);
    const say = (ref: OnboardingDraftBatch["notes"][number]) =>
      globalThis.say("literal" in ref
        ? { literal: ref.literal }
        : { ...ref, owner: ref.key.startsWith(SHARED_OWNER + ".") ? PLATFORM_TEXT_OWNER : d.plugin_id! });
    if (d.status === "pending")
      return (
        '<p class="mw-brief__quiet" role="status">' +
        (d.total > 1
          ? globalThis.t.text("workbench.context-onboarding.drafting-batch", { n: d.total, k: Math.min(d.batches.length + 1, d.total) })
          : globalThis.t.text("workbench.context-onboarding.finding-what-needs-materials")) +
        "</p>"
      );
    if (d.status === "failed" || !batches.length)
      return (
        '<p class="mw-brief__quiet">' +
        (d.error
          ? globalThis.t.text("workbench.context-onboarding.drafts-unavailable-reason", { reason: esc(d.error) })
          : globalThis.t.text("workbench.context-onboarding.drafts-unavailable")) +
        "</p>"
      );
    const open = candidates.filter((c) => !c.decision);
    if (!choices.draftPicked) choices.draftPicked = new Set(open.filter((c) => c.selected).map((c) => c.candidate_id));
    const truncated = batches.some((b) => b.truncated)
      ? '<p class="mw-brief__hint" data-cx-truncated>' + globalThis.t.text("common.model.answer-truncated") + "</p>"
      : "";
    const notes = truncated + batches
      .flatMap((b) => b.notes)
      .map((n) => '<p class="mw-brief__hint">' + say(n) + "</p>")
      .join("");
    if (!open.length)
      return '<p class="mw-brief__quiet">' + globalThis.t.text("workbench.context-onboarding.nothing-materials-needs-move") + "</p>" + notes;
    return (
      '<p class="mw-brief__hint">' +
      globalThis.t.text("workbench.context-onboarding.selected-drafts") +
      " <b>" +
      globalThis.t.text("workbench.context-onboarding.n-total-selected", { n: choices.draftPicked.size, total: open.length }) +
      '</b></p><ul class="mw-file-list cx-drafts">' +
      open
        .map((c) => {
          const k = TONE[c.label.state] || TONE.idle,
            meta = c.meta.map(say).filter(Boolean).join(" · ");
          return (
            '<li class="mw-file-row is-todo cx-draft"><label class="mw-file-row__label"><input type="checkbox" class="mw-check" id="cx-t-' +
            esc(c.candidate_id) +
            '" data-draft="' +
            esc(c.candidate_id) +
            '" ' +
            (choices.draftPicked!.has(c.candidate_id) ? "checked" : "") +
            '><span class="cx-draft-copy"><span class="mw-file-row__name">' +
            esc(c.title) +
            "</span>" +
            (meta ? '<small class="cx-draft-meta">' + meta + "</small>" : "") +
            (c.evidence ? '<small class="cx-draft-evidence">“' + esc(c.evidence) + "”</small>" : "") +
            "</span></label>" +
            status(globalThis.say.text({ owner: d.plugin_id!, ...c.label.text }), k[0], k[1]) +
            "</li>"
          );
        })
        .join("") +
      "</ul>" +
      notes +
      (referenceOnly
        ? '<p class="mw-brief__hint">' + globalThis.t.text("workbench.context-onboarding.reference-only-count", { n: referenceOnly }) + "</p>"
        : "")
    );
  }
  function review() {
    const journey = selection.journey!;
    const s = journey.summary!,
      draftsHtml = drafts(),
      picks = choices.draftPicked ? choices.draftPicked.size : 0;
    const left =
      (existing()
        ? question(
            globalThis.t.text("workbench.context-onboarding.name-summary-existing"),
            globalThis.t.text("workbench.context-onboarding.summary-goes-into-project", { project: journey.project_title || "" }),
          )
        : question(
            globalThis.t.text("workbench.context-onboarding.name-new-project"),
            globalThis.t.text("workbench.context-onboarding.project-suggestion-was-drawn-materials-name-summary-can"),
          )) +
      errorLine(page.error || journey.error) +
      lateNotice() +
      '<div class="ob-name"><label class="ob-label" for="cx-project-title">' +
      globalThis.t.text(existing() ? "workbench.context-onboarding.summary-title" : "workbench.context-onboarding.project-name") +
      '</label><input id="cx-project-title" class="mw-input ob-name__input" data-plain-field value="' +
      esc(s.title) +
      '"></div>' +
      '<div class="ob-name"><div class="cx-actions"><span class="ob-label">' +
      globalThis.t.text("workbench.context-onboarding.work-summary") +
      "</span>" +
      btn({
        variant: "ghost",
        size: "sm",
        label: globalThis.t.text(page.editing ? "workbench.context-onboarding.done-editing" : "workbench.context-onboarding.edit-summary"),
        attrs: { "data-action": "edit" },
      }) +
      "</div>" +
      (s.truncated ? note(globalThis.t.text("workbench.context-onboarding.summary-truncated"), "circle-alert", "warning") : "") +
      (page.editing
        ? '<textarea id="cx-summary-editor" class="mw-textarea cx-summary-editor" rows="10" aria-label="' +
          globalThis.t.text("workbench.context-onboarding.edit-summary") +
          '">' +
          esc(s.body) +
          "</textarea>"
        : '<div class="cx-summary">' + markdown(s.body) + "</div>") +
      "</div>" +
      note(
        globalThis.t.text("workbench.context-onboarding.sources-sources-materials-n", { sources: picked().length, n: s.references.length }),
        "note",
      ) +
      (s.references.length
        ? collapsible(
            globalThis.t.text("workbench.context-onboarding.based-these-materials-n", { n: s.references.length }),
            '<div class="cx-sources">' +
              s.references
                .map(
                  (r) =>
                    '<button type="button" class="cx-reference" data-cite="' +
                    r.label +
                    '"><span>' +
                    globalThis.t.text("workbench.context-onboarding.label-version-version", { label: r.label, version: r.version }) +
                    "</span>" +
                    esc(r.title) +
                    "</button>",
                )
                .join("") +
              picked()
                .filter((x) => x.error)
                .map((x) => '<p class="cx-source-meta">' + globalThis.t.text(names[x.kind]) + ": " + esc(x.error) + "</p>")
                .join("") +
              picked().map(issues).join("") +
              "</div>",
          )
        : "") +
      verificationPanel() +
      (existing() ? "" : takeChoice()) +
      documentsChoice() +
      "<div>" +
      btn({
        variant: "ghost",
        size: "md",
        icon: "undo",
        label: globalThis.t.text("workbench.context-onboarding.adjust-sources-redo"),
        attrs: { "data-action": "restart" },
      }) +
      "</div>";
    const right = briefPreview(
      s.title,
      s.body,
      draftsHtml ? { title: globalThis.t.text("workbench.context-onboarding.drafts-heading"), body: draftsHtml } : null,
      globalThis.t.text("workbench.context-onboarding.just-now-n-n", { n: s.references.length }),
    );
    return {
      kind: "onboard",
      view: "review",
      step: "start",
      left,
      right,
      bar: {
        start: exitButton() + stepsBar("start"),
        center: barStatus({
          glyph: "check",
          title: choices.draftPicked
            ? globalThis.t.text("workbench.context-onboarding.project-suggestion-ready-n-n", { n: picks })
            : globalThis.t.text("workbench.context-onboarding.project-suggestion-ready"),
          caption: globalThis.t.text(
            choices.draftPicked && choices.draftPicked.size
              ? "workbench.context-onboarding.summary-sources-and-selected-drafts"
              : "workbench.context-onboarding.summary-snapshot-its-sources-saved-project",
          ),
        }),
        end:
          secondary("workbench.context-onboarding.adjust-sources", "restart") +
          primaryText(
            page.busy
              ? globalThis.t.text("workbench.context-onboarding.saving")
              : picks
                ? globalThis.t.text("workbench.context-onboarding.use-count-count", { count: picks })
                : globalThis.t.text("workbench.context-onboarding.use-start"),
            "adopt",
            { disabled: page.busy },
          ),
      },
    };
  }
  function savingProject() {
    const journey = selection.journey!;
    const saving = journey.phase === "adopting";
    return {
      kind: "onboard",
      view: "saving",
      step: "start",
      left:
        question(
          journey.adoption!.title,
          globalThis.t.text(
            saving
              ? "workbench.context-onboarding.saving-project-materials-please-wait"
              : "workbench.context-onboarding.project-s-contents-confirmed-saving-again-resumes-same",
          ),
        ) + errorLine(page.error || journey.error),
      right: briefPreview(
        journey.adoption!.title,
        journey.adoption!.body || "",
        {
          title: globalThis.t.text("workbench.project-brief.next"),
          body:
            '<p class="mw-brief__quiet">' +
            globalThis.t.text(saving ? "workbench.context-onboarding.saving" : "workbench.context-onboarding.waiting-finish-saving") +
            "</p>",
        },
        globalThis.t.text("workbench.context-onboarding.just-now"),
      ),
      bar: {
        start: exitButton() + stepsBar("start"),
        center: barStatus({
          spin: saving,
          glyph: "folder",
          title: globalThis.t.text(
            saving ? "workbench.context-onboarding.saving-project-materials" : "workbench.context-onboarding.project-contents-confirmed",
          ),
          caption: globalThis.t.text("workbench.context-onboarding.one-moment"),
        }),
        end: primary(saving ? "workbench.context-onboarding.saving" : "workbench.context-onboarding.finish-saving-project", "adopt", {
          disabled: page.busy || saving,
        }),
      },
    };
  }

  return { installDraftWords, review, savingProject };
}
