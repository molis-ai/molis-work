import { objectLinkAt } from "@molis-ai/molis-work-contracts/platform/object-link";
import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { sceneIdOf } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { BlueprintAdoptionApplyResult, BlueprintAdoptionPreviewResult, BlueprintAdoptionTarget, BlueprintAdoptionUndoResult, BlueprintApplyStep, BlueprintLibraryResult } from "@molis-ai/molis-work-contracts/services/blueprints";
import { readEventStream } from "../browser-utils.js";
import { ONBOARDING_ADOPTING_PREFIX, forgetFirstTask, keepFirstTask, keepOpening, readFirstTask } from "../first-task.js";
import type { AskHost, Pack } from "./ask.js";
import { createSetups } from "./setups.js";
import { openingWith } from "../../setup-parts.js";
import { heldOf } from "./materials.js";
import { say, type Render } from "./parts.js";
import { chosenParts, documentsKeeper, folderTaker, keptDrafts, type Adopting, type PlanHost } from "./plan.js";
import { directory, included, invalidateSource, type Sessions } from "./selection.js";
import { api, contextPath, keepFailure, native, type Journey, type Problem, type Requests, type Saves, type SourceKind, type Space, type Talk } from "./state.js";
import { answersOf, canGoOn, lastRound, packAnswer, packQuestions, packWords, questionOf, type Asking, type TalkHost } from "./talk.js";
import { stageFiles, type Directories, type UploadStore } from "./uploads.js";

interface FlowHost extends Pick<AskHost, "selection" | "page" | "progress" | "sources"> {
  choices: PlanHost["choices"];
  render: Render;
  requests: Requests;
  sessions: Sessions;
  directories: Directories;
  saves: Saves;
  store: UploadStore;
  firstRun: boolean;
  installWords(journey: Journey): Promise<boolean>;
}

/**
 * The round's own course. The Host owns the round and its phase, the Assistant its conversation, and the scene service what is adopted;
 * this only takes the person from one step to the next and shows what each of them says.
 */
export function createFlow(host: FlowHost) {
  const { selection, page, progress, choices, render, sources, saves, requests } = host;
  let packs: readonly Pack[] = [], space: Space | null = null, talk: Talk | null = null, preview: BlueprintAdoptionPreviewResult | null = null;
  let adopting: Adopting = { state: "idle", steps: new Map() }, made: BlueprintAdoptionApplyResult | null = null, adopted: BlueprintAdoptionApplyResult | null = null, sending = false, planned = "", timer = 0, turn = 0, applyRequest = crypto.randomUUID();
  const replies: TalkHost["replies"] = new Map();
  const journeyOf = () => selection.journey!;
  /** What the person said and the Host has not taken yet; and, once it has, the round that was the last one before it, until the new one is read. */
  let unsent = "", before: string | null = null, missed: Problem = "", leaving = false;
  const awaited = () => before !== null && (lastRound(talk)?.run_id ?? "") === before;
  const inProject = (id: string) => "/projects/" + encodeURIComponent(id);
  /** Where the scene is previewed and adopted: in the space the person has, or outside every project while its project is not made. */
  const scenes = () => (selection.existing() ? inProject(journeyOf().project_id) : personal() ? inProject(PERSONAL_SPACE_PROJECT_ID) : "") + "/api/blueprints/";
  const works = () => (selection.existing() ? inProject(journeyOf().project_id) : "") + "/api/assistant/works/" + encodeURIComponent(journeyOf().arrangement!.work_id!);
  const running = () => { const round = lastRound(talk); return Boolean(round && !isTerminalAgentPhase(round.phase) && !questionOf(talk)); };
  const proposal = () => journeyOf().arrangement?.proposal ?? null;
  /** Each proposal is one of its own, also one that names the same scene again: the change that made it tells them apart. */
  const proposalAt = () => { const at = proposal()?.source; return !at ? "" : [at.kind === "draft" ? at.draft_id + "@" + at.revision : sceneIdOf(at), journeyOf().arrangement?.replaced?.change_id].join("#"); };
  /** Which plan it is: another one starts from what it says itself, the same one keeps what the person changed in it. */
  const planAt = () => journeyOf().pick ? "pack:" + journeyOf().pick!.scene_id : proposalAt();
  const pack = () => packs.find(one => sceneIdOf(one.source) === journeyOf().pick?.scene_id);
  /** The ready-made scene the plan is of: the one the person picked, or the one the Assistant proposed as it is. */
  const scene = () => { const source = proposal()?.source; return journeyOf().pick ? pack() : source && source.kind !== "draft" ? packs.find(one => sceneIdOf(one.source) === sceneIdOf(source)) : undefined; };
  /** Where a new space goes: where the person said, naming a new project included, or where the scene in the plan says as long as they did not. */
  const personal = () => !selection.existing() && (choices.personal ?? (!page.title && scene()?.place === "personal"));
  /** The person took this plugin out of the plan. */
  const leftOut = (plugin: string) => Boolean(preview?.parts.some(part => choices.left.has(part.part_id) && part.proposal.kind === "plugin" && part.proposal.plugin_uuid === plugin));
  /** What the plan opens: the plugins of the scene the person picked, or those the Assistant proposed, as a ready-made scene or of its own choice. */
  const opens = () => (journeyOf().pick ? pack() : proposal())?.plugins ?? [];
  /** The plan opens a plugin that works in a code folder. A project the person has keeps the folders it has. */
  const usesFolder = () => !selection.existing() && opens().some(id => !leftOut(id) && selection.config.folder_takers?.some(taker => taker.plugin_id === id));
  /** What the person brings now is for a scene they picked, which goes on with it. */
  const planAhead = () => Boolean(journeyOf().pick);
  /** What the picked scene asks before its plan. */
  const packAsks = (): Asking | undefined => {
    const picked = pack(), questions = picked ? packQuestions(picked, wordsOf) : [];
    return questions.length ? { prompt: "", questions } : undefined;
  };
  const asking = (): Asking | undefined => {
    const { pick } = journeyOf(), question = questionOf(talk);
    if (pick) return pick.answer === undefined ? packAsks() : undefined;
    return question && { prompt: question.prompt, questions: question.questions! };
  };
  const saidWish = () => talk?.rounds.some(round => round.text === journeyOf().wish?.trim()) ?? false;

  /* ───────── Reading how things stand ───────── */
  function watch(ms: number) {
    clearTimeout(timer);
    if (!document.hidden) timer = window.setTimeout(() => void look(), ms);
  }
  const unsettled = () => { const journey = journeyOf(); return awaited() || journey.phase === "reading" || journey.phase === "adopting" || journey.oauth_status === "pending" || running() || journey.phase === "arranging" && journey.drafts?.status === "pending"; };
  async function look() {
    const id = selection.journey?.id, mine = ++turn;
    if (!id) return;
    try {
      const latest = await requests.readJourney(id), view = latest.arrangement?.work_id ? await api<Talk>((latest.existing ? inProject(latest.project_id) : "") + "/api/assistant/works/" + encodeURIComponent(latest.arrangement.work_id)) : null;
      if (mine !== turn || selection.journey?.id !== id) return;
      const { phase, wish, sources: chosen, pick, oauth_status } = selection.journey;
      // The person's own words are newer than what was read of them, and so is their selection until it is saved.
      selection.journey = { ...latest, wish: wish ?? latest.wish, ...(phase === "selecting" && latest.phase === "selecting" ? { sources: chosen, pick } : {}) };
      talk = view;
      if (missed && page.error === missed) page.error = "";
      missed = "";
      if (oauth_status === "pending" && latest.oauth_status !== "pending") await signedIn(latest);
      await settle(phase);
    } catch (error) {
      if (mine !== turn) return;
      page.error = missed = keepFailure(error);
    }
    render();
    if (selection.journey && unsettled()) watch(1200);
    if (selection.journey?.drafts?.batches.length && await host.installWords(selection.journey)) render();
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { clearTimeout(timer); return; }
    if (selection.journey && unsettled()) watch(0);
    // A model connected in another window lets the round go on.
    if (page.at === "model") void modelChanged();
  });
  window.addEventListener("pageshow", event => { if (event.persisted) void modelChanged(); });

  /** What the new state calls for, when it is the next step and not a choice. */
  async function settle(was: Journey["phase"]) {
    const journey = journeyOf();
    if (was === "reading" && journey.phase === "arranging") return afterReading();
    // Adopted before this page was opened: the Host went on by itself, and there is no plan here to show it on.
    if (was === "adopting" && !preview) { if (journey.phase === "complete") return land(); if (journey.phase === "failed") adopting = { ...adopting, state: "failed" }; }
    if (page.at !== "talk") return;
    const question = questionOf(talk);
    if (question && page.decide && canGoOn(question.questions!, new Map())) { replies.clear(); return answer(); }
    // The Assistant's proposal opens by itself, unless the person has picked a scene since.
    if (!journey.pick && proposal() && planAt() !== planned && !running() && !question) await openPlan();
  }
  async function afterReading() {
    if (heldOf({ ...host, packs: () => packs, space: () => space, words: () => "", planAhead }).length) { page.at = "materials"; return; }
    if (planAhead()) return openPlan();
    page.at = "talk";
    await tell(journeyOf().wish?.trim() && !saidWish() ? journeyOf().wish! : say("workbench.arrange.from-materials"));
  }

  /* ───────── The conversation ───────── */
  async function tell(text: string) {
    sending = true; unsent = text; page.error = ""; page.decide = false; replies.clear(); render();
    const last = lastRound(talk)?.run_id ?? "", { project_title, wish } = journeyOf();
    try { selection.journey = { ...await api<Journey>(requests.endpoint("say"), { text, request_id: crypto.randomUUID() }), project_title, wish }; unsent = ""; before = last; watch(300); }
    catch (error) { page.error = keepFailure(error); }
    finally { sending = false; }
  }
  /** What was asked stands answered from here, also when it was left: it is not asked again for this scene. */
  function keepAnswer() {
    const { pick } = journeyOf(), picked = pack();
    if (!pick || !picked || pick.answer !== undefined) return;
    pick.answer = answersOf(packQuestions(picked, wordsOf), replies)[0] ?? null;
    replies.clear();
  }
  async function answerPack() {
    keepAnswer();
    await saves.save();
    if (selection.picked().length) await toMaterials(); else await openPlan();
  }
  async function answer() {
    if (journeyOf().pick) return answerPack();
    const question = questionOf(talk), round = lastRound(talk);
    if (!question || !round) return;
    sending = true; render();
    try {
      talk = await api<Talk>(works() + "/answer", { run_id: round.run_id, pending_id: question.pending_id, pending_revision: question.pending_revision, answers: answersOf(question.questions!, replies) });
      replies.clear(); watch(300);
    } catch (error) { page.error = keepFailure(error); } finally { sending = false; }
  }

  /* ───────── From the first step to the plan ───────── */
  async function begin() {
    page.error = "";
    if (journeyOf().phase === "failed") await reopen();
    const journey = journeyOf();
    // Their own words take the place of the scene picked before, and of where it was to go. In a conversation the Host drops it as it takes them.
    const same = !journey.pick && proposal() && saidWish();
    if (journey.pick || journey.phase === "selecting" && !same) choices.personal = null;
    if (journey.phase !== "selecting") {
      if (same) return openPlan();
      page.at = "talk";
      return tell(journey.wish?.trim() || say("workbench.arrange.from-materials"));
    }
    delete journey.pick;
    if (same) journey.previewed = true;
    await saves.save();
    if (!selection.picked().length) return same ? openPlan() : onward();
    await toMaterials();
  }
  async function toMaterials() {
    page.folder = null;
    for (const source of selection.picked()) if (directory(source) && native && !source.metadata) await host.directories.metadata(source);
    const closed = selection.picked().find(source => directory(source) && source.error), empty = selection.picked().find(source => directory(source) && source.metadata && !source.metadata.files.length);
    if (closed || empty) page.folder = { state: closed ? "closed" : "empty", kind: (closed ?? empty)!.kind, name: folderOf((closed ?? empty)!.kind) };
    journeyOf().previewed = true;
    page.at = "materials";
    await saves.save();
  }
  const folderOf = (kind: SourceKind) => selection.grants[kind]?.path?.split("/").filter(Boolean).pop() ?? "";
  async function choosePack(id: string) {
    const open = await reopen();
    if (!open) return;
    journeyOf().pick = { scene_id: id }; page.error = ""; planned = ""; choices.personal = null; choices.left.clear(); replies.clear();
    await saves.save();
    if (asking()) { page.at = "talk"; return; }
    if (selection.picked().length) await toMaterials(); else await openPlan();
  }
  /** The chosen folder gives nothing to read, or may not be read. The scene goes on without it. */
  async function withoutFolder() {
    for (const source of selection.picked()) if (source.error || source.metadata && !source.metadata.files.length) source.selected = false;
    page.folder = null;
    if (selection.picked().length) return toMaterials();
    await saves.save();
    await openPlan();
  }
  /** Past the materials: the model if a sentence has to be understood and there is none, then what was brought, then the conversation. */
  async function onward() {
    const journey = journeyOf();
    page.error = ""; page.unticked.clear();
    if (!planAhead() && !selection.config.ai_available) { page.at = "model"; return; }
    if (journey.phase === "selecting" && selection.picked().length) return read();
    if (planAhead()) return openPlan();
    page.at = "talk";
    await tell(journey.wish?.trim() && !saidWish() ? journey.wish : say("workbench.arrange.from-materials"));
  }
  async function read() {
    page.at = "talk"; unsent = ""; render();
    if (journeyOf().phase === "selecting") {
      if (selection.picked().some(source => !sources.previewReady(source))) throw new Error(say("workbench.context-onboarding.complete-sources-skip-what-don-t-need-time"));
      for (const source of selection.picked()) if (source.metadata && !included(source).length) source.selected = false;
      await stageFiles(selection, progress, render, requests.endpoint);
      await saves.save();
    }
    selection.journey = { ...await api<Journey>(requests.endpoint("start"), {}), project_title: journeyOf().project_title };
    if (journeyOf().phase === "arranging") return afterReading();
    watch(400);
  }
  /** Sources change only while the round is being chosen. Going back to them keeps the conversation and what was read. */
  async function reopen(): Promise<boolean> {
    if (journeyOf().phase === "selecting") return true;
    const { wish, project_title, sources: read } = journeyOf();
    selection.journey = { ...await api<Journey>(requests.endpoint("reopen"), {}), project_title };
    if (wish) journeyOf().wish = wish;
    for (const kind of sources.kinds) if (!selection.source(kind)) journeyOf().sources.push(read.find(one => one.kind === kind) ?? { kind, selected: false, days: 30 });
    return true;
  }

  /* ───────── The plan, and the person's yes ───────── */
  function targetOf(): BlueprintAdoptionTarget {
    return selection.existing() || personal() ? { kind: "current_project" } : { kind: "new_project", display_name: title() };
  }
  const packSays = (field: "title" | "first_task") => { const picked = pack(); return picked ? packWords(picked, field, packAnswer(picked, journeyOf().pick!.answer, wordsOf), wordsOf) : ""; };
  const title = () => choices.title?.trim() || page.title || (journeyOf().pick ? packSays("title") : proposal()?.title) || say("workbench.context-onboarding.new-project");
  const wordsOf = (ref: Pack["title"]) => "literal" in ref ? ref.literal : globalThis.say.text({ owner: "workbench", ...ref });
  const firstTask = () => choices.firstTask ?? (journeyOf().pick ? packSays("first_task") : proposal()?.first_task ?? "");
  async function readPreview() {
    const picked = scene(), at = journeyOf().pick ? null : proposal();
    if (!picked && at?.source.kind !== "draft") throw new Error(say("workbench.arrange.plan.gone"));
    const source = picked?.source ?? at!.source;
    const part_ids = picked?.part_ids ?? (source.kind === "draft" ? (await api<{ draft: { blueprint: { parts: { part_id: string }[] } } }>((selection.existing() ? scenes() : "/api/blueprints/") + "draft?id=" + encodeURIComponent(source.draft_id))).draft.blueprint.parts.map(part => part.part_id) : []);
    preview = await api<BlueprintAdoptionPreviewResult>(scenes() + "preview", { source, target: targetOf(), part_ids });
    applyRequest = crypto.randomUUID();
  }
  async function openPlan() {
    if (planAt() !== planned) { choices.left.clear(); choices.title = null; choices.firstTask = null; choices.take = null; }
    page.at = "plan"; planned = planAt(); preview = null; render();
    await showPlan();
  }
  async function showPlan() {
    page.error = "";
    try { await readPreview(); } catch (error) { page.error = keepFailure(error); }
  }
  function progressOf(at: string, id: string) {
    const following = new AbortController();
    void (async () => {
      const response = await molisWorkRequest<Response>(at + "events?id=" + encodeURIComponent(id), { as: "response", signal: following.signal, headers: { accept: "text/event-stream" } });
      if (response.ok && response.body) await readEventStream(response.body, { message(raw, event) {
        if (event !== "progress") return;
        const { kind, step } = JSON.parse(raw) as { kind: string; step: BlueprintApplyStep };
        if (kind === "apply") { (adopting.steps as Map<string, BlueprintApplyStep>).set(step.part_id, step); render(); }
      } });
    })().catch(() => { /* The whole result comes with the answer; this only shows it sooner. */ });
    return () => following.abort();
  }
  /** From outside every project the first answer only makes the project; the scene is then carried out inside it, by the same request. */
  async function applyScene() {
    const body = { preview_id: preview!.preview_id, part_ids: chosenParts(preview!, choices), request_id: applyRequest };
    if (preview!.target.kind === "new_project") made ??= await api<BlueprintAdoptionApplyResult>(scenes() + "apply", body);
    const at = made?.target.kind === "project" ? inProject(made.target.project_id) + "/api/blueprints/" : scenes(), stop = progressOf(at, body.preview_id);
    try { return await api<BlueprintAdoptionApplyResult>(at + "apply", body); } finally { stop(); }
  }
  /** A reload in the middle goes on with the same request and what the person changed, so nothing is made twice or put back in. */
  function keepUnderway() {
    const { left, drafts, ...rest } = choices;
    try { sessionStorage.setItem(ONBOARDING_ADOPTING_PREFIX + journeyOf().id, JSON.stringify({ preview, request: applyRequest, choices: { ...rest, left: [...left], drafts: drafts && [...drafts] } })); } catch { /* Without it a reload shows the plan again. */ }
  }
  const dropUnderway = () => { try { sessionStorage.removeItem(ONBOARDING_ADOPTING_PREFIX + journeyOf().id); } catch { /* Nothing was kept. */ } };
  function takeUnderway(): boolean {
    try {
      const kept = JSON.parse(sessionStorage.getItem(ONBOARDING_ADOPTING_PREFIX + journeyOf().id) ?? "null");
      if (!kept) return false;
      preview = kept.preview; applyRequest = kept.request; planned = planAt();
      Object.assign(choices, kept.choices, { left: new Set(kept.choices.left), drafts: kept.choices.drafts && new Set(kept.choices.drafts) });
      return true;
    } catch { return false; }
  }
  const setting = (state: Adopting["state"], steps = adopting.steps) => { adopting = { state, steps, ...(leaving ? { leaving } : {}) }; };
  async function adopt() {
    page.error = "";
    if (!adopted) {
      // Where it goes is settled with the yes, whatever is read of the round from here.
      const { personal: said } = choices;
      choices.personal = personal();
      const target = targetOf();
      if (!made && target.kind === "new_project" && preview!.target.kind === "new_project" && preview!.target.display_name !== target.display_name) await readPreview();
      setting("scene", new Map()); keepUnderway(); render();
      try { adopted = await applyScene(); }
      catch (error) {
        leaving = false;
        // Its project is there: only the same request goes on with it. Anywhere else the plan is looked at again as things are now.
        if (made) { setting("stopped"); throw error; }
        setting("idle", new Map()); dropUnderway(); choices.personal = said;
        await readPreview().catch(() => { /* The first refusal is the one that is said. */ });
        throw error;
      }
      putFirstTask(); putOpening();
    }
    setting("materials", new Map(adopted.steps.map(step => [step.part_id, step]))); render();
    const planHost = { ...host, choices, preview: () => preview, packs: () => packs, space: () => space, words: wordsOf, adopting: () => adopting, firstTask, title, usesFolder, planAhead, personal } satisfies PlanHost, take = preview ? folderTaker(planHost) : "", keeper = documentsKeeper(planHost);
    if (leaving) void goOnceTaken();
    const done = await api<Journey>(requests.endpoint("adopt"), { adoption_id: adopted.adoption_id, keep: keptDrafts(planHost), ...(personal() ? { space: PERSONAL_SPACE_PROJECT_ID } : {}),
      ...(keeper ? { documents_taker: keeper.plugin_id } : {}), ...(take ? { take, first_task: firstTask().trim() } : {}) }).catch(error => { page.error = keepFailure(error); return null; });
    if (done) selection.journey = { ...done, project_title: journeyOf().project_title };
    setting(done?.phase === "complete" ? "done" : "failed");
    if (done?.phase !== "complete") return;
    dropUnderway();
    await host.store.clearJourneyUploads(done.id);
    if (!preview || leaving) land();
  }
  /** Not waiting: what was started is still finished and the materials are handed over. The Host goes on with them by itself once it has them. */
  function leave() {
    leaving = true; setting(adopting.state); render();
    if (adopting.state === "materials") void goOnceTaken();
  }
  async function goOnceTaken() {
    const { id } = journeyOf(), taken = () => requests.readJourney(id).then(({ phase }) => phase !== "arranging" && phase !== "selecting", () => false);
    while (leaving && adopting.state === "materials") {
      if (await taken()) return land();
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  }
  async function undoTidy() {
    const { undo } = await api<BlueprintAdoptionUndoResult>(scenes() + "revert", { adoption_id: adopted!.adoption_id, request_id: adopted!.adoption_id + ":revert" });
    adopting = { ...adopting, state: "undone", stayed: undo.steps.filter(step => step.state !== "restored" && step.state !== "detached") };
  }
  /** The space this round set up: what the adoption answered, or the round's own once the Host has filed it there. */
  const landing = () => { const target = adopted?.target ?? made?.target; return !target ? journeyOf().project_id : target.kind === "project" ? target.project_id : PERSONAL_SPACE_PROJECT_ID; };
  /** Once a plugin has the code folder, it has the first task too, in its own box: that is the page the person lands on. */
  const handedOver = () => { const { adoption, take_result: result } = journeyOf(); return Boolean(adoption?.take && result && !result.not_taken); };
  /** How a saved setup stood, for a project made with it: the workbench lays its panes out so the first time it opens. */
  function putOpening() {
    const { opening } = scene() ?? {}, target = adopted?.target;
    if (!opening || selection.existing() || target?.kind !== "project") return;
    const stands = openingWith(opening, plugin => !leftOut(plugin));
    if (stands) keepOpening(target.project_id, stands);
  }
  function putFirstTask() {
    const task = page.tidy ? "" : firstTask().trim();
    if (handedOver()) forgetFirstTask();
    else if (task) keepFirstTask(landing(), task);
  }
  function land() {
    if (adopting.state !== "undone") putFirstTask();
    goIn();
  }
  function goIn() {
    const journey = journeyOf(), home = inProject(landing()) + "/";
    const take = journey.adoption?.take, opened = journey.take_result?.open;
    location.assign(take && !journey.take_result?.not_taken ? objectLinkAt(home.slice(0, -1), opened ? { surface: take.surface, id: opened.item_id, title: opened.title } : { surface: take.surface }) : home);
  }

  /* ───────── Leaving, and coming back ───────── */
  async function skip() {
    if (selection.existing()) { location.assign(inProject(journeyOf().project_id) + "/"); return; }
    if (host.firstRun || !selection.journey) { await Promise.resolve(saves.flush()).catch(() => {}); location.assign(inProject(PERSONAL_SPACE_PROJECT_ID) + "/"); return; }
    if (adopting.state !== "idle") return land();
    await saves.flush();
    const made = await api<Journey>(requests.endpoint("adopt"), { blank: true, title: choices.title?.trim() || page.title || say("workbench.context-onboarding.new-project") });
    if (made.phase !== "complete") throw new Error(made.error ?? say("workbench.context-onboarding.saving-didn-t-finish-try-again"));
    location.assign(inProject(made.project_id) + "/");
  }
  async function start() {
    const old = selection.journey?.id;
    if (old) await host.store.clearJourneyUploads(old);
    selection.uploads.clear();
    talk = null; before = null; unsent = "";
    const made = await api<Journey>(contextPath, { id: crypto.randomUUID(), project_id: requests.project || undefined });
    selection.journey = made.existing ? await requests.readJourney(made.id) : made;
    journeyOf().sources = sources.kinds.map(kind => ({ kind, selected: false, days: 30 }));
    const url = new URL(location.href);
    url.searchParams.set("journey", made.id); url.searchParams.delete("oauth");
    history.replaceState(null, "", url);
    page.error = ""; page.at = "ask";
  }
  // A project the person has knows which scenes it already holds.
  const readPacks = async () => { packs = (await api<BlueprintLibraryResult>((selection.existing() ? inProject(journeyOf().project_id) : "") + "/api/blueprints/library")).packs; };
  const setups = createSetups({ page, render, packs: () => packs, readPacks, words: wordsOf });
  async function load() {
    const { params } = requests;
    page.tidy = params.has("tidy"); page.title = (params.get("name") ?? "").trim();
    try {
      selection.config = await requests.readConfig();
      await host.directories.refreshGrants();
      const id = params.get("journey");
      if (id) selection.journey = await requests.readJourney(id); else await start();
      const journey = journeyOf();
      await readPacks();
      // Loaded again once it was done: what was kept of the first task stands, with the person's own words, unless the plugin has it.
      if (journey.phase === "complete") { if (handedOver() && readFirstTask(landing())) forgetFirstTask(); goIn(); return; }
      if (journey.requires_reselection) await start();
      if (journeyOf().phase === "selecting") {
        journeyOf().sources = sources.kinds.map(kind => journeyOf().sources.find(source => source.kind === kind) ?? { kind, selected: false, days: 30 });
        await host.store.restoreUploadFiles();
        for (const source of selection.picked()) if (!directory(source) && source.metadata?.files.length && !sources.ready(source)) {
          invalidateSource(source); delete source.metadata; source.selected = false;
          page.error = say("workbench.context-onboarding.last-time-s-materials-can-t-be-reused");
        }
        mailDefaults();
      }
      await host.sessions.refresh();
      if (journeyOf().existing) void api<Space>(requests.endpoint("space") + "?project=" + encodeURIComponent(journeyOf().project_id)).then(now => { space = now; render(); }, error => { page.error = keepFailure(error); render(); });
      await resume(params.get("oauth"));
    } catch (error) { page.loadError = error; }
    render();
    if (selection.journey && unsettled()) watch(400);
  }
  /** Puts the person back on the step their round had reached. */
  async function resume(oauth: string | null) {
    const journey = journeyOf();
    if (oauth === "failed" || oauth === "cancelled" || journey.oauth_status === "failed") page.error = journey.error || say("workbench.context-onboarding.mail-not-connected-yet", { provider: sources.mailAccountTitle(selection.source("mail")) });
    if (oauth === "connected") { const mail = selection.source("mail"); if (mail) mail.selected = true; await saves.save(); }
    if (takeUnderway()) { page.at = "plan"; void adopt().catch(error => { page.error = keepFailure(error); }).finally(() => render()); return; }
    if (journey.phase === "selecting" && pack() && !page.error) {
      if (asking()) { page.at = "talk"; return; }
      if (!selection.picked().length) return openPlan();
    }
    // Gone back and started again with the same words, it is that plan again.
    if (journey.phase === "selecting" && journey.previewed && !journey.pick && journey.arrangement?.work_id && proposal() && !selection.picked().length && !page.error) {
      talk = await api<Talk>(works());
      if (saidWish()) return openPlan();
    }
    if (journey.phase === "selecting") { page.at = journey.previewed && selection.picked().length && !page.error ? "materials" : "ask"; return; }
    if (journey.adoption) { page.at = "plan"; adopting = { state: journey.phase === "adopting" ? "materials" : "failed", steps: new Map() }; adopted = { adoption_id: "", steps: [] } as unknown as BlueprintAdoptionApplyResult; return; }
    if (journey.arrangement?.work_id) talk = await api<Talk>(works());
    page.at = "talk";
    if (journey.phase === "arranging" && journey.pick) return openPlan();
    if (journey.phase === "arranging" && !talk) { page.at = selection.config.ai_available ? "ask" : "model"; return; }
    await settle(journey.phase);
  }
  /** The sign-in is over: the account it connected is the Host's to name, and one that did not go through is said. */
  async function signedIn({ oauth_status, error, sources: read }: Journey) {
    selection.config = await requests.readConfig();
    const mail = selection.source("mail"), now = read.find(source => source.kind === "mail");
    if (oauth_status === "connected" && mail) {
      Object.assign(mail, { selected: true, service_id: now?.service_id ?? mail.service_id, connection_id: now?.connection_id ?? mail.connection_id });
      mailDefaults();
      await saves.save();
    } else page.error = error || say("workbench.context-onboarding.mail-not-connected-yet", { provider: sources.mailAccountTitle(mail) });
  }
  function mailDefaults() {
    const mail = selection.source("mail"), provider = sources.mailProvider(mail);
    if (!mail) return;
    if (!mail.service_id && provider) mail.service_id = provider.service_id;
    const [account] = sources.mailConnections(mail);
    if (!mail.connection_id && account) mail.connection_id = account.connection_id;
  }
  async function modelChanged() {
    const latest = await requests.readConfig().catch(() => null);
    if (latest) { selection.config = latest; mailDefaults(); render(); }
  }
  /** Mail is read through the account's own connection. Without one the person signs in, in the page or in their own browser. */
  async function connectMail() {
    const mail = selection.source("mail")!, provider = sources.mailProvider(mail);
    if (!provider) return;
    mail.selected = true; mail.service_id = provider.service_id;
    await saves.save();
    const { authorization_url } = await api<{ authorization_url: string }>("/api/settings/connectors/methods/oauth/start", { service_id: provider.service_id, display_name: provider.title, onboarding_id: journeyOf().id, onboarding_first_run: host.firstRun });
    if (!globalThis.molisWorkOpenExternalUrl) { location.assign(authorization_url); return; }
    await globalThis.molisWorkOpenExternalUrl(authorization_url);
    journeyOf().oauth_status = "pending";
    watch(1500);
  }
  /** The folder for the code: from the system's own window, which the Host opens on this computer. Closing it changes nothing. */
  async function chooseFolder() {
    const { code_folder } = await api<{ code_folder: string | null }>(requests.endpoint("folder"), {});
    if (code_folder) { journeyOf().code_folder = code_folder; choices.take = null; }
  }
  async function skipMail() {
    selection.source("mail")!.selected = false;
    delete journeyOf().oauth_status;
    await saves.save();
  }
  async function decideSecret(key: string, decision: "strip" | "exclude") {
    selection.journey = { ...await api<Journey>(requests.endpoint("secret"), { key, decision }), project_title: journeyOf().project_title };
    if (journeyOf().phase === "reading") { page.at = "talk"; watch(400); } else await afterReading();
  }
  async function back() {
    const from = page.at;
    page.error = ""; page.folder = null;
    const journey = journeyOf(), selecting = journey.phase === "selecting";
    if (from === "model" && selection.picked().length && selecting) { page.at = "materials"; return; }
    page.at = "ask";
    if (!selecting) return;
    journey.previewed = false;
    if (from === "materials") { for (const kind of page.unticked) selection.source(kind)!.selected = true; page.unticked.clear(); }
    // Back among the scenes none is picked; the one pressed next asks again.
    delete journey.pick;
    await saves.save();
  }

  return {
    load, start, begin, onward, choosePack, toMaterials, withoutFolder, reopen, answer, tell, openPlan, showPlan, adopt, undoTidy, land, skip, back, connectMail, skipMail, decideSecret, modelChanged, chooseFolder,
    leave, underway: () => adopting.state === "scene" || adopting.state === "materials",
    again: () => unsent ? tell(unsent) : talk && journeyOf().phase !== "selecting" ? tell(say("workbench.arrange.talk.once-more")) : onward(),
    readAgain: read,
    decide: async () => { page.decide = true; await settle(journeyOf().phase); },
    where: async () => { choices.personal = !personal(); await showPlan(); },
    waiting: () => sending || awaited() || running(),
    setups, asking, usesFolder, planAhead, personal, packAsks: () => Boolean(packAsks()),
    // One this space already holds is not offered again.
    packs: () => packs.filter(one => !one.in_use), space: () => space, talk: () => talk, preview: () => preview, adopting: () => adopting, replies, firstTask, title, words: wordsOf,
  };
}
export type Flow = ReturnType<typeof createFlow>;
