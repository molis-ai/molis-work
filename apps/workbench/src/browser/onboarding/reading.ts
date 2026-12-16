import { amount, barStatus, btn, errorLine, esc, note, primary, progressBar, question, secondary, stageHead, type Steps } from "./parts.js";
import type { Recovery } from "./recovery.js";
import type { Selection, Page } from "./state.js";
import type { Timing } from "./types.js";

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

export function readingView(selection: Selection, { error, busy }: Page, { exitButton, stepsBar }: Steps, recovery: Recovery) {
  const { picked, config } = selection,
    journey = selection.journey!;
  const { receipts, scopeDeltaCard, verificationPanel, staleSummaryCard, lateNotice, failureGuidance } = recovery;
  const done = picked().filter((s) => s.references || s.error).length,
    total = Math.max(1, picked().length);
  const materialsReady =
    journey.phase === "failed" && journey.needs_model && picked().some((s) => s.references?.length || s.held_secrets?.length);
  if (materialsReady) {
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
      right:
        stageHead(globalThis.t.text("workbench.context-onboarding.materials-read"), "") + receipts() + verificationPanel() + staleSummaryCard(),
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
  const synthesis = journey.synthesis,
    todo = journey.drafts && journey.drafts.status !== "none" ? journey.drafts : null,
    bytes = journey.reading_bytes?.total ? journey.reading_bytes : null;
  // Reading goes by bytes; the summary and the todo drafts by their calls, with what is left timed by the calls done (2026-10-22).
  const summing = done >= picked().length && reading,
    calls = synthesis?.batches;
  const phases: Phase[] = [
    [
      globalThis.t.text("workbench.context-onboarding.reading-materials-2"),
      (files.total
        ? globalThis.t.text("workbench.context-onboarding.done-total-total", { done: files.done, total: files.total })
        : globalThis.t.text("workbench.context-onboarding.done-total-total", { done, total: picked().length })) +
        (bytes ? " · " + amount(Math.min(bytes.done, bytes.total)) + " / " + amount(bytes.total) : ""),
      done >= picked().length ? "done" : "progress",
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
  const queuedHint =
    reading && (files.total > 1 || (synthesis && synthesis.total > 1))
      ? note(
          globalThis.t.text(
            files.done < files.total
              ? "workbench.context-onboarding.that-s-lot-material-read-one-file-time"
              : "workbench.context-onboarding.can-leave-page-pick-up-where-left-off",
          ),
          "clock",
        )
      : "";
  const left =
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
    scopeDeltaCard() +
    lateNotice() +
    queuedHint +
    errorLine(journey.error || error) +
    failureGuidance() +
    (reading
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
          (picked().some((s) => s.references?.length)
            ? btn({
                variant: "secondary",
                size: "sm",
                label: globalThis.t.text("workbench.context-onboarding.bring-materials-start"),
                attrs: { "data-action": "materials-only" },
              })
            : "") +
          "</div>"
        : "") +
    note(globalThis.t.text("workbench.context-onboarding.only-what-just-selected-read"), "shield");
  return {
    kind: "onboard",
    view: "reading",
    step: "reading",
    left,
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
      receipts() +
      verificationPanel() +
      staleSummaryCard(),
    bar: {
      start: exitButton() + stepsBar("reading"),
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
