import type { ArrivalMotion } from "../arrival/chooser.js";
import { bindActions, bindDrop, bindEdits } from "./actions.js";
import { createJourney } from "./journey.js";
import { createModelSlide, type ModelSlide } from "./model-slide.js";
import { btn, createStage, createSteps, createWelcome, empty, errorLine, primary, question, type Steps, type Welcome } from "./parts.js";
import { createRecovery, readingView, type Recovery } from "./recovery.js";
import { createBlankName, createDialogs, createReview } from "./review.js";
import { createHandoff, scopeView, type Handoff } from "./scope.js";
import { createSelection, createSessions, type Sessions, type Sources } from "./selection.js";
import { createSourceView, type SourceView } from "./sources.js";
import {
  api,
  Choices,
  createSaves,
  failureText,
  journeyRequests,
  keepFailure,
  native,
  Page,
  Progress,
  Selection,
  type Render,
  type Requests,
  type Step,
} from "./state.js";
import { createDirectories, createUploads, createUploadStore } from "./uploads.js";

interface StepViewCtx {
  page: Page;
  selection: Selection;
  progress: Progress;
  choices: Choices;
  steps: Steps;
  welcome: Welcome;
  handoff: Handoff;
  sources: Sources;
  sessions: Sessions;
  sourceView: SourceView;
  recovery: Recovery;
  model: ModelSlide;
  blankForm: () => Step;
  review: () => Step;
  savingProject: () => Step;
}

function renderStepView(ctx: StepViewCtx): Step {
  const { page, selection, progress, choices, steps, welcome, handoff, sources, sessions, sourceView, recovery, model } = ctx;
  const { introStep, loadError, blank, error } = page;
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
      bar: { start: steps.exitButton(), center: "", end: "" },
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
      bar: { start: steps.exitButton(), center: "", end: "" },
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
        start: steps.exitButton() + steps.stepsBar("sources"),
        center: "",
        end: primary("workbench.context-onboarding.choose-materials-again", "new-journey"),
      },
    };
  if (journey.adoption) return ctx.savingProject();
  if (blank) return ctx.blankForm();
  const modelHere = journey.phase === "selecting" || journey.phase === "failed";
  if (modelHere && !uploading && !readingLocal && model.active) return model.view();
  if (journey.phase === "selecting")
    return journey.previewed && !blank
      ? scopeView(selection, page, progress, sources, sessions, steps, sourceView, handoff, recovery)
      : sourceView.sourcesView();
  return journey.summary ? ctx.review() : readingView(selection, page, steps, recovery);
}

/* ───────── A model connected while this journey is open: read it again when the stage is showing the step. ───────── */
function bindModelReadyChannel(requests: Requests, selection: Selection, stage: { lastView: string | null; render: Render }) {
  let otherTabs: BroadcastChannel | null = null;
  try {
    otherTabs = new BroadcastChannel("molis-work:model-ready");
  } catch {
    otherTabs = null;
  }
  if (otherTabs)
    otherTabs.onmessage = () => {
      requests
        .readConfig()
        .then((latest) => {
          selection.config = latest;
          if (stage.lastView === "preview" || stage.lastView === "materials" || stage.lastView === "model") stage.render();
        })
        .catch((error) => {
          console.warn("onboarding: failed to refresh model config after broadcast", error);
        });
    };
}

async function initArrivalAndLoad(arrival: ArrivalMotion, page: Page, render: Render, load: () => Promise<void>) {
  try {
    arrival.mountCaption(document.querySelector(".arrival-titlebar > [data-caption]"));
    let arrived: string | null = null;
    try {
      arrived = sessionStorage.getItem("molis-work:arrived");
      sessionStorage.setItem("molis-work:arrived", "1");
    } catch {
      arrived = null;
    }
    const mark = document.querySelector(".arrival-titlebar [data-wordmark]");
    if (page.introStep !== "opening") {
      if (!arrived) arrival.typeWordmark(mark, { pace: "quick", delay: 250 });
      else arrival.settleWordmark(mark);
    }
  } catch (e) {
    page.loadError = e;
    page.error = keepFailure(e);
    render();
    return;
  }
  await load();
}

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
  const steps = createSteps(firstRun, document.body.hasAttribute("data-onboarding-no-project"));
  const stage = createStage(
    shell,
    selection,
    page,
    steps,
    () =>
      renderStepView({
        page,
        selection,
        progress,
        choices,
        steps,
        welcome,
        handoff,
        sources,
        sessions,
        sourceView,
        recovery,
        model,
        blankForm: blankName.blankForm,
        review,
        savingProject,
      }),
    () => welcome.startOpening(),
  );
  const { render } = stage;
  // Back from signing in (also in the desktop's outside browser, which has no record of it) the opening is behind the person.
  const welcome = createWelcome(page, app, arrival, firstRun && !requests.params.has("oauth"), steps, render);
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
        } catch (error) {
          page.error = keepFailure(error);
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
  bindActions({
    ...shell,
    selection,
    page,
    progress,
    render,
    directories,
    uploads,
    flow,
    sessions,
    sources,
    dialogs,
    saves,
    welcome,
    model,
    exitPath: steps.exitPath,
  });
  welcome.bindKeys(bar);
  bindModelReadyChannel(requests, selection, stage);
  void initArrivalAndLoad(arrival, page, render, flow.load);
  model.bindKeys();
}

mount();
