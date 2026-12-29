import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { sceneIdOf } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { statusOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type {
  BlueprintAdoptionApplyResult,
  BlueprintAdoptionPreviewResult,
  BlueprintAdoptionTarget,
  BlueprintAdoptionUndoResult,
  BlueprintApplyStep,
  BlueprintLibraryResult,
} from "@molis-ai/molis-work-contracts/services/blueprints";
import { readEventStream } from "../browser-utils.js";
import { ONBOARDING_ADOPTING_PREFIX, forgetFirstTask, keepFirstTask, keepOpening, readFirstTask } from "../first-task.js";
import { openingWith } from "../../setup-parts.js";
import type { AskHost, Pack } from "./ask.js";
import { say, type Render } from "./parts.js";
import { chosenParts, documentsKeeper, folderTaker, keptDrafts, type Adopting, type PlanHost } from "./plan.js";
import { api, keepFailure, sameJourney, type Journey, type Requests, type Saves, type Space } from "./state.js";
import { packAnswer, packWords } from "./talk.js";
import type { UploadStore } from "./uploads.js";

export const inProject = (id: string) => "/projects/" + encodeURIComponent(id);

export const wordsOfPack = (ref: Pack["title"]) =>
  "literal" in ref ? ref.literal : globalThis.say.text({ owner: "workbench", ...ref });

export interface AdoptionContext extends Pick<AskHost, "selection" | "page" | "progress" | "sources"> {
  readonly choices: PlanHost["choices"];
  readonly render: Render;
  readonly requests: Requests;
  readonly saves: Saves;
  readonly store: UploadStore;
  readonly packs: () => readonly Pack[];
  readonly space: () => Space | null;
  readonly journeyOf: () => Journey;
  readonly pack: () => Pack | undefined;
  readonly proposal: () => NonNullable<Journey["arrangement"]>["proposal"] | null;
  readonly planAt: () => string;
  readonly planAhead: () => boolean;
}

function streamAdoptionProgress(at: string, id: string, onStep: (step: BlueprintApplyStep) => void): () => void {
  const following = new AbortController();
  void (async () => {
    const response = await molisWorkRequest<Response>(at + "events?id=" + encodeURIComponent(id), {
      as: "response",
      signal: following.signal,
      headers: { accept: "text/event-stream" },
    });
    if (response.ok && response.body) {
      await readEventStream(response.body, {
        message(raw, event) {
          if (event !== "progress") return;
          const { kind, step } = JSON.parse(raw) as { kind: string; step: BlueprintApplyStep };
          if (kind === "apply") onStep(step);
        },
      });
    }
  })().catch(() => { /* The whole result comes with the answer; this only shows it sooner. */ });
  return () => following.abort();
}

function keepUnderwayAdoption(journeyId: string, preview: BlueprintAdoptionPreviewResult | null, applyRequest: string, choices: PlanHost["choices"]): void {
  const { left, drafts, ...rest } = choices;
  try {
    sessionStorage.setItem(
      ONBOARDING_ADOPTING_PREFIX + journeyId,
      JSON.stringify({ preview, request: applyRequest, choices: { ...rest, left: [...left], drafts: drafts && [...drafts] } }),
    );
  } catch { /* Without it a reload shows the plan again. */ }
}

function dropUnderwayAdoption(journeyId: string): void {
  try { sessionStorage.removeItem(ONBOARDING_ADOPTING_PREFIX + journeyId); }
  catch { /* Nothing was kept. */ }
}

function readUnderwayAdoption(journeyId: string): { preview: BlueprintAdoptionPreviewResult | null; request: string; choices: Record<string, unknown> & { left: string[]; drafts?: string[] } } | null {
  try {
    return JSON.parse(sessionStorage.getItem(ONBOARDING_ADOPTING_PREFIX + journeyId) ?? "null");
  } catch {
    return null;
  }
}

function createLandingActions(
  ctx: AdoptionContext,
  readState: () => {
    adopting: Adopting;
    made: BlueprintAdoptionApplyResult | null;
    adopted: BlueprintAdoptionApplyResult | null;
    scene: Pack | undefined;
    leftOut: (plugin: string) => boolean;
    firstTask: () => string;
  },
) {
  const { selection, page, journeyOf } = ctx;
  /** The space this round set up: what the adoption answered, or the round's own once the Host has filed it there. */
  const landing = () => {
    const { adopted, made } = readState();
    const target = adopted?.target ?? made?.target;
    return !target ? journeyOf().project_id : target.kind === "project" ? target.project_id : PERSONAL_SPACE_PROJECT_ID;
  };
  /** Once a plugin has the code folder, it has the first task too, in its own box: that is the page the person lands on. */
  const handedOver = () => { const { adoption, take_result: result } = journeyOf(); return Boolean(adoption?.take && result && !result.not_taken); };
  /** How a saved setup stood, for a project made with it: the workbench lays its panes out so the first time it opens. */
  const putOpening = () => {
    const { scene, adopted, leftOut } = readState();
    const { opening } = scene ?? {}, target = adopted?.target;
    if (!opening || selection.existing() || target?.kind !== "project") return;
    const stands = openingWith(opening, plugin => !leftOut(plugin));
    if (stands) keepOpening(target.project_id, stands);
  };
  const putFirstTask = () => {
    const task = page.tidy ? "" : readState().firstTask().trim();
    if (handedOver()) forgetFirstTask();
    else if (task) keepFirstTask(landing(), task);
    else if (!page.tidy && readState().scene?.ask?.first_task_on_skip === "blank" && readFirstTask(landing())) forgetFirstTask();
  };
  const goIn = () => {
    const journey = journeyOf(), home = inProject(landing()) + "/";
    const take = journey.adoption?.take, opened = journey.take_result?.open;
    location.assign(take && !journey.take_result?.not_taken ? objectLinkAt(home.slice(0, -1), opened ? { surface: take.surface, id: opened.item_id, title: opened.title } : { surface: take.surface }) : home);
  };
  const land = () => {
    if (readState().adopting.state !== "undone") putFirstTask();
    goIn();
  };
  const landIfComplete = () => {
    if (handedOver() && readFirstTask(landing())) forgetFirstTask();
    goIn();
  };
  return { putOpening, putFirstTask, land, landIfComplete };
}

/**
 * Plan preview, two-phase blueprint adoption, SSE progress, crash-safe reload recovery (`sessionStorage`),
 * undo tidy, and landing navigation (C-08 / C-09).
 */
export function createAdoption(ctx: AdoptionContext) {
  const { selection, page, choices, render, requests, packs, space, journeyOf, pack, proposal, planAt, planAhead } = ctx;
  let preview: BlueprintAdoptionPreviewResult | null = null;
  let adopting: Adopting = { state: "idle", steps: new Map() };
  let made: BlueprintAdoptionApplyResult | null = null;
  let adopted: BlueprintAdoptionApplyResult | null = null;
  let planned = "";
  let applyRequest: string = crypto.randomUUID();
  let leaving = false;

  /** The ready-made scene the plan is of: the one the person picked, or the one the Assistant proposed as it is. */
  const scene = () => {
    const source = proposal()?.source;
    return journeyOf().pick ? pack() : source && source.kind !== "draft" ? packs().find(one => sceneIdOf(one.source) === sceneIdOf(source)) : undefined;
  };
  /** Where a new space goes: where the person said, naming a new project included, or where the scene in the plan says as long as they did not. */
  const personal = () => !selection.existing() && (choices.personal ?? (!page.title && scene()?.place === "personal"));
  /** The person took this plugin out of the plan. */
  const leftOut = (plugin: string) => Boolean(preview?.parts.some(part => choices.left.has(part.part_id) && part.proposal.kind === "plugin" && part.proposal.plugin_uuid === plugin));
  /** What the plan opens: the plugins of the scene the person picked, or those the Assistant proposed, as a ready-made scene or of its own choice. */
  const opens = () => (journeyOf().pick ? pack() : proposal())?.plugins ?? [];
  /** The plan opens a plugin that works in a code folder. A project the person has keeps the folders it has. */
  const usesFolder = () => !selection.existing() && opens().some(id => !leftOut(id) && selection.config.folder_takers?.some(taker => taker.plugin_id === id));
  /** Where the scene is previewed and adopted: in the space the person has, or outside every project while its project is not made. */
  const scenes = () => (selection.existing() ? inProject(journeyOf().project_id) : personal() ? inProject(PERSONAL_SPACE_PROJECT_ID) : "") + "/api/blueprints/";
  const packSays = (field: "title" | "first_task") => {
    const picked = pack();
    return picked ? packWords(picked, field, packAnswer(picked, journeyOf().pick!.answer, wordsOfPack), wordsOfPack) : "";
  };
  const title = () => choices.title?.trim() || page.title || (journeyOf().pick ? packSays("title") : proposal()?.title) || say("workbench.context-onboarding.new-project");
  const firstTask = () => choices.firstTask ?? (journeyOf().pick ? packSays("first_task") : proposal()?.first_task ?? "");
  const targetOf = (): BlueprintAdoptionTarget =>
    selection.existing() || personal() ? { kind: "current_project" } : { kind: "new_project", display_name: title() };
  const setting = (state: Adopting["state"], steps = adopting.steps) => {
    adopting = { state, steps, ...(leaving ? { leaving } : {}) };
  };

  async function readPreview() {
    const picked = scene(), at = journeyOf().pick ? null : proposal();
    if (!picked && at?.source.kind !== "draft") throw new Error(say("workbench.arrange.plan.gone"));
    const source = picked?.source ?? at!.source;
    const part_ids = picked?.part_ids ?? (source.kind === "draft" ? (await api<{ draft: { blueprint: { parts: { part_id: string }[] } } }>((selection.existing() ? scenes() : "/api/blueprints/") + "draft?id=" + encodeURIComponent(source.draft_id))).draft.blueprint.parts.map(part => part.part_id) : []);
    return api<BlueprintAdoptionPreviewResult>(scenes() + "preview", { source, target: targetOf(), part_ids });
  }
  function usePreview(next: BlueprintAdoptionPreviewResult) {
    preview = next;
    applyRequest = crypto.randomUUID();
  }
  async function showPlan() {
    // A preview belongs to one destination. Never offer the previous one while the new one is loading or unavailable.
    page.error = ""; preview = null; render();
    try { usePreview(await readPreview()); } catch (error) { page.error = keepFailure(error); }
  }
  async function openPlan() {
    if (planAt() !== planned) {
      const pick = journeyOf().pick;
      choices.left.clear(); choices.take = null;
      choices.title = pick?.title ?? null;
      choices.firstTask = pick?.first_task ?? null;
      if (pick) choices.personal = pick.personal ?? null;
    }
    page.at = "plan"; planned = planAt();
    await showPlan();
  }
  /** From outside every project the first answer only makes the project; the scene is then carried out inside it, by the same request. */
  async function applyScene() {
    const body = { preview_id: preview!.preview_id, part_ids: chosenParts(preview!, choices), request_id: applyRequest };
    if (preview!.target.kind === "new_project") made ??= await api<BlueprintAdoptionApplyResult>(scenes() + "apply", body);
    const at = made?.target.kind === "project" ? inProject(made.target.project_id) + "/api/blueprints/" : scenes();
    const stop = streamAdoptionProgress(at, body.preview_id, step => {
      (adopting.steps as Map<string, BlueprintApplyStep>).set(step.part_id, step);
      render();
    });
    try { return await api<BlueprintAdoptionApplyResult>(at + "apply", body); } finally { stop(); }
  }

  // The Host reserves a project ID before it creates the project. Only a definitive
  // refusal without that reservation lets us replace the preview and request ID.
  async function projectMayExist(error: unknown) {
    const status = statusOf(error);
    if (!status || status < 400 || status >= 500 || stepOf(error) === "check_result") return true;
    try {
      const { adoptions } = await api<BlueprintLibraryResult>(scenes() + "library?preview=" + encodeURIComponent(preview!.preview_id));
      return adoptions.length > 0;
    } catch { return true; }
  }

  const { putOpening, putFirstTask, land, landIfComplete } = createLandingActions(ctx, () => ({
    adopting, made, adopted, scene: scene(), leftOut, firstTask,
  }));

  async function goOnceTaken() {
    const { id } = journeyOf(), taken = () => requests.readJourney(id).then(({ phase }) => phase !== "arranging" && phase !== "selecting", () => false);
    while (leaving && adopting.state === "materials") {
      if (await taken()) return land();
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  }
  /** Not waiting: what was started is still finished and the materials are handed over. The Host goes on with them by itself once it has them. */
  function leave() {
    leaving = true; setting(adopting.state); render();
    if (adopting.state === "materials") void goOnceTaken();
  }
  async function adopt() {
    page.error = "";
    if (!adopted) {
      // Only a first confirmation can still be edited. A retry continues the request already in progress.
      if (adopting.state === "idle") {
        const { id, project_id, pick, phase } = journeyOf(), edits = page.planEdits;
        if (pick && phase === "selecting") await ctx.saves.save();
        if (!sameJourney(selection.journey, { id, project_id })) return;
        const target = targetOf(), before = preview?.target;
        const renamed = target.kind === "new_project" && before?.kind === "new_project" && before.display_name !== target.display_name;
        if (page.planEdits === edits && renamed) {
          const next = await readPreview();
          if (!sameJourney(selection.journey, { id, project_id })) return;
          if (page.planEdits === edits) usePreview(next);
        }
        if (page.planEdits !== edits) {
          page.error = say("workbench.arrange.plan.changed");
          if (pick && phase === "selecting") await ctx.saves.flush();
          return;
        }
      }
      // Where it goes is settled with the yes, whatever is read of the round from here.
      const { personal: said } = choices;
      choices.personal = personal();
      setting("scene", new Map()); keepUnderwayAdoption(journeyOf().id, preview, applyRequest, choices); render();
      try { adopted = await applyScene(); }
      catch (error) {
        leaving = false;
        if (made) { setting("stopped"); throw error; }
        if (preview?.target.kind === "new_project" && await projectMayExist(error)) { setting("unconfirmed"); throw error; }
        setting("idle", new Map()); dropUnderwayAdoption(journeyOf().id); choices.personal = said;
        await readPreview().then(usePreview).catch(() => { /* The first refusal is the one that is said. */ });
        throw error;
      }
      putFirstTask(); putOpening();
    }
    setting("materials", new Map(adopted.steps.map(step => [step.part_id, step]))); render();
    const planHost = { ...ctx, choices, preview: () => preview, packs, space, words: wordsOfPack, adopting: () => adopting, firstTask, title, usesFolder, planAhead, personal } satisfies PlanHost;
    const take = preview ? folderTaker(planHost) : "", keeper = documentsKeeper(planHost);
    if (leaving) void goOnceTaken();
    const done = await api<Journey>(requests.endpoint("adopt"), { adoption_id: adopted.adoption_id, keep: keptDrafts(planHost), ...(personal() ? { space: PERSONAL_SPACE_PROJECT_ID } : {}),
      ...(keeper ? { documents_taker: keeper.plugin_id } : {}), ...(take ? { take, first_task: firstTask().trim() } : {}) }).catch(error => { page.error = keepFailure(error); return null; });
    if (done) selection.journey = { ...done, project_title: journeyOf().project_title };
    setting(done?.phase === "complete" ? "done" : "failed");
    if (done?.phase !== "complete") return;
    dropUnderwayAdoption(journeyOf().id);
    await ctx.store.clearJourneyUploads(done.id);
    if (!preview || leaving) land();
  }
  async function undoTidy() {
    const { undo } = await api<BlueprintAdoptionUndoResult>(scenes() + "revert", { adoption_id: adopted!.adoption_id, request_id: adopted!.adoption_id + ":revert" });
    adopting = { ...adopting, state: "undone", stayed: undo.steps.filter(step => step.state !== "restored" && step.state !== "detached") };
  }
  function takeUnderway(): boolean {
    const kept = readUnderwayAdoption(journeyOf().id);
    if (!kept) return false;
    preview = kept.preview; applyRequest = kept.request; planned = planAt();
    setting("scene");
    Object.assign(choices, kept.choices, { left: new Set(kept.choices.left), drafts: kept.choices.drafts && new Set(kept.choices.drafts) });
    return true;
  }
  function restoreExistingAdoption(phase: Journey["phase"]) {
    page.at = "plan";
    adopting = { state: phase === "adopting" ? "materials" : "failed", steps: new Map() };
    adopted = { adoption_id: "", steps: [] } as unknown as BlueprintAdoptionApplyResult;
  }

  return {
    openPlan, showPlan, adopt, leave, undoTidy, land, landIfComplete, takeUnderway, restoreExistingAdoption,
    markFailed: () => { adopting = { ...adopting, state: "failed" }; },
    clearPlanned: () => { planned = ""; },
    planned: () => planned,
    preview: () => preview,
    adopting: () => adopting,
    underway: () => adopting.state === "scene" || adopting.state === "materials",
    usesFolder, personal, title, firstTask,
  };
}
