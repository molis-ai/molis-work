import { bindActions } from "./actions.js";
import { api, failureText, journeyRequests, keepFailure } from "./api.js";
import { createBlankName } from "./blank-name.js";
import { createDialogs } from "./dialogs.js";
import { createDirectories } from "./directories.js";
import { bindDrop } from "./drop.js";
import { bindEdits } from "./edits.js";
import { native } from "./files.js";
import { createJourney } from "./journey.js";
import { createModelSlide } from "./model-slide.js";
import { btn, createSteps, empty, errorLine, primary, question } from "./parts.js";
import { readingView } from "./reading.js";
import { createRecovery } from "./recovery.js";
import { createStage } from "./render.js";
import { createReview } from "./review.js";
import { createSaves } from "./saves.js";
import { scopeView } from "./scope.js";
import { createSelection } from "./selection.js";
import { createSessions } from "./sessions.js";
import { createSourceView } from "./sources.js";
import { Choices, Page, Progress, Selection } from "./state.js";
import { createHandoff } from "./take.js";
import type { Step } from "./types.js";
import { createUploadStore } from "./upload-store.js";
import { createUploads } from "./uploads.js";
import { createWelcome } from "./welcome.js";

/** The Host owns the journey and its phases. This page owns the selection and the current step. */
function mount() {
  const arrival = window.molisArrival;
  const frame = document.querySelector<HTMLElement>(".arrival"),
    app = document.getElementById("cx-app");
  const dialog = document.querySelector<HTMLDialogElement>("#cx-dialog"),
    bar = document.querySelector<HTMLElement>(".arrival-bar");
  if (!frame || !app || !dialog || !bar || !arrival) return;
  const firstRun = document.body.dataset.onboardingMode === "first_run";
  const shell = { frame, app, bar, arrival, firstRun };
  const page = new Page(),
    progress = new Progress(),
    selection = new Selection(),
    choices = new Choices();
  const requests = journeyRequests(selection);
  const steps = createSteps(firstRun);
  const { exitButton, stepsBar } = steps;
  const stage = createStage(shell, selection, page, steps, view, () => welcome.startOpening());
  const { render } = stage;
  const welcome = createWelcome(page, app, arrival, firstRun, steps, render);
  const sources = createSelection(selection, native);
  const saves = createSaves(selection, choices);
  const directories = createDirectories(selection, progress, render, saves.save);
  const store = createUploadStore(selection, progress);
  const uploads = createUploads(selection, progress, page, render, saves.save, store);
  const sessions = createSessions(selection, page, sources, { api, render, save: saves.save });
  const sourceView = createSourceView(selection, page, progress, sources, sessions, steps, directories);
  const handoff = createHandoff(selection, choices, steps);
  const recovery = createRecovery(selection, page, sources);
  const { review, savingProject, installDraftWords } = createReview(selection, page, choices, steps, requests, recovery, handoff, render);
  const model = createModelSlide(
    {
      render,
      reload: async () => {
        try {
          selection.config = await requests.readConfig();
        } catch {
          /* Keep the existing model line. */
        }
      },
      modelLabel: () => selection.config.model || "",
      scopeDeltaHtml: recovery.scopeDeltaCard,
      staleSummaryHtml: recovery.staleSummaryCard,
      reviewFiles: () => {
        page.reviewFiles = true;
      },
      showModel: () => {
        page.reviewFiles = false;
      },
      problem: () => (page.error ? failureText(page.error) : ""),
      startOffer: () => {
        const total = sources.selectionTotal(),
          missing = selection.picked().some((s) => !sources.previewReady(s));
        return {
          aiAvailable: Boolean(selection.config.ai_available),
          disabled: !!(page.busy || missing || (!total.count && !selection.picked().some((s) => s.kind === "mail"))),
        };
      },
    },
    steps,
  );
  const flow = createJourney({
    selection,
    page,
    progress,
    choices,
    app,
    frame,
    render,
    requests,
    sources,
    sessions,
    directories,
    saves,
    store,
    model,
    handoff,
    installDraftWords,
  });
  const blankName = createBlankName(page, app, bar, steps, render, flow.adopt);
  const dialogs = createDialogs(dialog, selection, page, requests, render);

  function view(): Step {
    const { introStep, loadError, blank, error, reviewFiles } = page;
    const { journey } = selection;
    const { uploading, readingLocal } = progress;
    if (introStep === "opening") return welcome.opening();
    if (introStep === "language") return welcome.language();
    if (introStep === "appearance") return welcome.appearance();
    if (!journey && !loadError)
      return {
        kind: "onboard",
        view: "loading",
        step: "",
        html:
          '<div class="stage-single"><div class="stage-sheet" data-ob-view="loading"><div class="ob-error-page"><h1 id="ob-title" tabindex="-1">' +
          globalThis.t.text("workbench.context-onboarding.start-what-re-working") +
          '</h1><p role="status">' +
          globalThis.t.text("workbench.context-onboarding.checking-available-sources") +
          "</p></div></div></div>",
        bar: { start: exitButton(), center: "", end: "" },
      };
    if (!journey)
      return {
        kind: "onboard",
        view: "error",
        step: "",
        html:
          '<div class="stage-single"><div class="stage-sheet" data-ob-view="error"><div class="ob-error-page">' +
          empty({
            icon: "circle-alert",
            title: globalThis.t.text("workbench.context-onboarding.onboarding-can-t-open-right-now"),
            body: failureText(loadError),
            action: btn({
              variant: "secondary",
              size: "md",
              label: globalThis.t.text("common.control.retry"),
              attrs: { "data-action": "load-again" },
            }),
          }) +
          "</div></div></div>",
        bar: { start: exitButton(), center: "", end: "" },
      };
    if (choices.takeNotice) return handoff.takeNotTaken();
    if (journey.requires_reselection)
      return {
        kind: "onboard",
        view: "reselect",
        step: "sources",
        left: question(globalThis.t.text("workbench.context-onboarding.continue-work"), journey.error) + (error ? errorLine(error) : ""),
        right:
          '<div class="ob-preview">' +
          empty({
            icon: "folder",
            title: globalThis.t.text("workbench.context-onboarding.materials-need-be-chosen-again"),
            body: globalThis.t.text("workbench.context-onboarding.last-time-s-materials-can-t-be-reused"),
          }) +
          "</div>",
        bar: {
          start: exitButton() + stepsBar("sources"),
          center: "",
          end: primary("workbench.context-onboarding.choose-materials-again", "new-journey"),
        },
      };
    if (journey.adoption) return savingProject();
    if (blank) return blankName.blankForm();
    const modelHere = journey.phase === "selecting" || journey.phase === "failed";
    if (modelHere && !uploading && !readingLocal && (model.active || (journey.phase === "selecting" && journey.previewed && !reviewFiles))) {
      if (!model.active) model.ensure();
      return model.view();
    }
    if (journey.phase === "selecting")
      return journey.previewed && !blank
        ? scopeView(selection, page, progress, sources, sessions, steps, sourceView, handoff, recovery)
        : sourceView.sourcesView();
    return journey.summary ? review() : readingView(selection, page, steps, recovery);
  }

  bindEdits({
    root: frame,
    app,
    selection,
    page,
    progress,
    choices,
    sources,
    saves,
    uploads,
    render,
    updateBlankName: blankName.updateBlankName,
    refreshSelection: sourceView.refreshSelection,
  });
  bindDrop(frame, page, progress, uploads, render, saves.save);
  frame.addEventListener("invalid", blankName.showMissingBlankName, true);
  frame.addEventListener("submit", blankName.submitBlankName);
  bindActions({ ...shell, selection, page, progress, render, directories, uploads, flow, sessions, sources, dialogs, saves, welcome, model });
  welcome.bindKeys(bar);

  /* ───────── A model connected while this journey is open: read it again when the stage is showing the step. ───────── */
  let otherTabs = null;
  try {
    otherTabs = new BroadcastChannel("molis-work:model-ready");
  } catch (unavailable) {
    otherTabs = null;
  }
  if (otherTabs)
    otherTabs.onmessage = () => {
      requests
        .readConfig()
        .then((latest) => {
          selection.config = latest;
          if (stage.lastView === "preview" || stage.lastView === "materials" || stage.lastView === "model") render();
        })
        .catch(() => undefined);
    };
  void (async () => {
    try {
      arrival.mountCaption(document.querySelector(".arrival-titlebar > [data-caption]"));
      const arrived = (() => {
        try {
          const previous = sessionStorage.getItem("molis-work:arrived");
          sessionStorage.setItem("molis-work:arrived", "1");
          return previous;
        } catch {
          return null;
        }
      })();
      const mark = document.querySelector(".arrival-titlebar [data-wordmark]");
      if (page.introStep === "opening" && arrived === "login") {
        // Paint the same sheet while the journey loads. The normal render supplies its controls when ready.
        stage.resumeOpening();
        app.innerHTML = welcome.opening().html;
        welcome.startOpening(true);
      } else if (page.introStep !== "opening") {
        if (!arrived) arrival.typeWordmark(mark, { pace: "quick", delay: 250 });
        else arrival.settleWordmark(mark);
      }
    } catch (e) {
      page.loadError = e;
      page.error = keepFailure(e);
      render();
      return;
    }
    await flow.load();
  })();
  model.bindKeys();
}

mount();
