import { CODING_PLUGIN_ID } from "../../contract.js";
import { t as uiText, listArg, format, renderCodingRoundMaterials, type MwCodingRoundMaterialItem, renderResumePrompt } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingIntentOptions, noticeFields } from "../../words.js";
import { el, sessionTitle } from "../dom.js";
import { renderDirectory, clearWorkspaceSync, followWorkspace, isWorkspaceSynced, showWorkspace } from "./workspace.js";
import { controls, api, status, sessionSending, openMaterials, sessionPath } from "./helpers.js";
import type { Page } from "./page.js";
import { drawWelcomePrep, refreshRunPrep } from "./prep-fold.js";
import type { SessionRecord, StateRead, ContinuationRead, RecoveryReport, RoundSelection, StartedRound } from "./shapes.js";
import type { MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { readCurrent } from "./read.js";
import { readRecovery } from "./goals.js";
import type { UiReturnOutcome } from "@molis-ai/molis-work-plugin-sdk";

const stateReads = new WeakMap<Page, { seq: number; created: Map<string, { record: SessionRecord; afterSeq: number }> }>();
const stateTracker = (page: Page) => {
  let tracker = stateReads.get(page);
  if (!tracker) stateReads.set(page, tracker = { seq: 0, created: new Map() });
  return tracker;
};

/** Keeps a freshly created session visible until a `/state` read that began after `POST /sessions` settles. */
export function noteCreatedSession(page: Page, session: SessionRecord): void {
  const tracker = stateTracker(page);
  tracker.created.set(session.session_id, { record: session, afterSeq: tracker.seq });
}

/** Puts the session's remembered start (intent, model, directory, effort) back on the composer. */
export function applyConfiguration(page: Page) {
  const { q } = page, { composerModels } = page.refs, { s } = page;
  const config = s.configurations.get(s.current), unstarted = !s.runtimeSessionId && !s.allRuns.length;
  if (config) {
    const model = unstarted && s.state.models[0];
    const defaultWorkspace = unstarted ? s.state.workspace?.workspace_id || (s.state.workspaces?.length === 1 ? s.state.workspaces[0]!.workspace_id : "") : "";
    s.intent = config.intent || "discuss";
    composerModels.choose(config.provider_id && config.model_id ? JSON.stringify([config.provider_id, config.model_id]) : model ? JSON.stringify([model.provider_id, model.model_id]) : "");
    s.workspaceId = config.workspace_id || defaultWorkspace;
    composerModels.apply(config);
  }
  s.worktree = config?.worktree ?? null;
  // A session pointed at one of the Host's worktrees names that worktree: it is where its next round runs.
  const workspace = s.state.workspaces?.find(item => item.workspace_id === s.workspaceId);
  showWorkspace(page, workspace ? s.worktree?.canonical_path ?? workspace.canonical_path : undefined, s.workspaceId ? uiText.text("coding.workspace.unavailable") : uiText.text("coding.workspace.choose-first"));
  if (!q<HTMLDialogElement>("[data-coding-workspace-dialog]").open) q<HTMLSelectElement>("[data-coding-workspace-choice]").value = s.workspaceId;
}

/** Keeps what the composer is set to as the open session's start. */
export function rememberConfiguration(page: Page) {
  const { composerModels, draft } = page.refs, { s } = page;
  if (!draft.owns(s.current)) return;
  const [provider, model] = JSON.parse(composerModels.value() || "[]") as [string?, string?];
  const writers = s.configurations.get(s.current)?.writer_assignments;
  s.configurations.set(s.current, {
    intent: s.intent, provider_id: provider || "", model_id: model || "", ...composerModels.effort(), workspace_id: s.workspaceId, ...(writers ? { writer_assignments: writers } : {}),
    ...(s.worktree ? { worktree: s.worktree } : {}),
  });
}

/** The person changed what the next round starts with (the way of working, the model, its effort): kept as the session's start and saved. */
export function configurationChanged(page: Page) {
  const { readText, refs, s } = page, id = s.current;
  rememberConfiguration(page);
  controls(page);
  void refs.draft.flush().then(() => page.refs.hooks.surfaceChanged(page, id)).catch(error => status(page, { error, context: readText("coding.configuration.unsaved") }));
}

/** The next round's way of working, chosen in the bar, by a command or by a suggestion on the welcome. */
export function chooseIntent(page: Page, value: string) {
  if (page.s.intent === value) return;
  page.s.intent = value;
  configurationChanged(page);
}

/**
 * A session named by its first task renames its open tab too, while Coding is the surface on show (its tab is then the active one
 * and only its title changes). Whichever read sees the new name first does it.
 */
export function retitle(page: Page, id: string, before: string | undefined | false, after: string | undefined | false) {
  const { host, root } = page;
  if (id && id === page.s.current && before && after && before !== after && root.getBoundingClientRect().width > 0) host.openItem(CODING_PLUGIN_ID, id, after);
}

/** The runtime's roles decide which kinds of round the composer offers. */
function drawIntents(page: Page, result: StateRead) {
  const { readText, s } = page;
  const runtime = result.sessions.find(session => session.session_id === s.current)?.runtime_id || result.project_runtime_id;
  const roles = result.runtimes.find(item => item.runtime_id === runtime)?.roles || [];
  const needs: Readonly<Record<string, string>> = { parallel: "writers", collaborate: "coordinator", execute: "builder", edit: "writer" };
  s.intents = codingIntentOptions(readText, intent => !needs[intent] || Boolean(roles.find(role => role.role_id === needs[intent])?.available));
}

/** The directories the person may run rounds in, as the composer's choice. */
function drawWorkspaces(page: Page, result: StateRead) {
  const { q } = page, { s } = page;
  const prevWorking = s.workspaceId || "";
  const selected = result.workspaces.find(item => item.workspace_id === s.workspaceId) || result.workspace || (result.workspaces.length === 1 ? result.workspaces[0] : null);
  const config = s.current ? s.configurations.get(s.current) : undefined;
  if (!config) s.workspaceId = selected?.workspace_id || "";
  else if (!s.runtimeSessionId && !s.allRuns.length) {
    const model = result.models[0], workspace = !config.workspace_id && selected?.workspace_id, pickModel = !config.provider_id && !config.model_id && model;
    if (workspace || pickModel) {
      const id = s.current;
      s.configurations.set(id, { ...config, ...(workspace ? { workspace_id: workspace } : {}), ...(pickModel ? { provider_id: model.provider_id, model_id: model.model_id } : {}) });
      void page.refs.draft.flush().then(() => page.refs.hooks.surfaceChanged(page, id)).catch(() => {});
    }
  }
  showWorkspace(page, selected?.canonical_path, uiText.text("coding.workspace.choose-first"));
  const choice = q<HTMLSelectElement>("[data-coding-workspace-choice]"), key = JSON.stringify(result.workspaces);
  const workspacesChanged = choice.dataset.options !== key;
  if (workspacesChanged) {
    choice.replaceChildren(...result.workspaces.map(item => {
      const option = el("option", item.canonical_path);
      option.value = item.workspace_id;
      return option;
    }));
    choice.dataset.options = key;
    choice.value = s.workspaceId;
  }
  if (!q<HTMLDialogElement>("[data-coding-workspace-dialog]").open) choice.value = s.workspaceId;
  if (workspacesChanged || prevWorking !== s.workspaceId) {
    // The session may have restored its folder before this first list of authorized directories arrived.
    if (selected?.realpath_verified && config?.workspace_id === selected.workspace_id && s.workspaceId === selected.workspace_id) {
      if (!isWorkspaceSynced(page, selected.workspace_id)) void followWorkspace(page);
    } else {
      if (prevWorking !== s.workspaceId) clearWorkspaceSync(page);
      page.refs.filesFace?.follow(s.workspaceId);
    }
  }
}

/** The environment as it was just read: on the welcome of a session with no round yet, or in the newest round's fold. */
export function drawEnvironmentReadiness(page: Page, readiness: StateRead["environment_readiness"], drawn?: ReadonlySet<string>) {
  const { s, turns } = page;
  if (turns.hasAttribute("data-coding-welcoming")) {
    drawWelcomePrep(page, readiness, Boolean(readiness) && !s.worktree && (!s.workspaceId || readiness?.workspace_id === s.workspaceId));
    return;
  }
  turns.querySelector(":scope > [data-coding-prep]")?.remove();
  refreshRunPrep(page, drawn);
}

async function readState(page: Page) {
  const { composerModels } = page.refs, { s } = page;
  const beforeRecord = s.current ? s.state.sessions.find(item => item.session_id === s.current) : undefined;
  const before = beforeRecord ? sessionTitle(beforeRecord) : undefined;
  const defaultFolder = s.state.workspaces?.find(item => item.default === true)?.workspace_id;
  const path = s.workspaceId && s.workspaceId !== defaultFolder ? "/state?workspace_id=" + encodeURIComponent(s.workspaceId) : "/state";
  const tracker = stateTracker(page), seq = ++tracker.seq;
  const result = await api<StateRead>(page, path);
  const missing: SessionRecord[] = [];
  for (const [id, entry] of tracker.created) {
    if (result.sessions.some(item => item.session_id === id) || entry.afterSeq < seq) tracker.created.delete(id);
    else missing.push(entry.record);
  }
  s.state = missing.length ? { ...result, sessions: [...missing, ...result.sessions] } : result;
  s.stateLoaded = true;
  const afterRecord = s.current ? result.sessions.find(item => item.session_id === s.current) : undefined;
  retitle(page, s.current, before, afterRecord ? sessionTitle(afterRecord) : undefined);
  composerModels.fill(result.models);
  if (s.current && !s.configurations.get(s.current) && !composerModels.value() && result.models[0]) {
    composerModels.choose(JSON.stringify([result.models[0].provider_id, result.models[0].model_id]));
  }
  drawWorkspaces(page, result);
  drawIntents(page, result);
  applyConfiguration(page);
  drawEnvironmentReadiness(page, result.environment_readiness);
  renderDirectory(page);
  controls(page);
}

/** Reads the project's state (sessions, models, directories); a read asked for while one is under way follows it, once. */
export function refreshState(page: Page): Promise<void> {
  const { lifetime, s } = page;
  const run = () => {
    const read = readState(page).finally(() => {
      s.stateRead = null;
    });
    s.stateRead = read;
    return read;
  };
  if (!s.stateRead) return run();
  s.stateNext ??= s.stateRead.catch(() => {
    // The read under way failed; the one waiting asks again while the view is still visible.
  }).then(() => {
    s.stateNext = null;
    if (!lifetime.visible) return;
    return s.stateRead ?? run();
  });
  return s.stateNext;
}

// Merged from browser/main/composer.ts
/** What the Host said about the digest a round started from: written by the model (with its cost) or by the Host. */
function digestNote(page: Page, started: StartedRound | null) {
  const digest = started?.digest;
  if (!digest) return;
  const tokens = digest.usage ? format.number(digest.usage.input + digest.usage.output) : "";
  const note = digest.source !== "model" ? uiText.text("coding.digest.host", { reason: digest.problem || "" }) : digest.usage ? uiText.text("coding.digest.model-usage", { tokens }) : uiText.text("coding.digest.model", { tokens });
  status(page, digest.truncated ? `${note} ${uiText.text("coding.timeline.truncated")}` : note, digest.truncated || digest.source !== "model");
}

/**
 * One pick that could not be read, as the Host names it (`agent.material_unreadable`, `AgentUnreadableMaterial`) when a round starts or
 * when it checks picks for a queued round, a delegation, a delivery or a supplement.
 */
interface FailedMaterialItem {
  readonly index?: number;
  readonly key?: string;
  readonly version_uuid?: string;
  readonly version?: number;
  readonly title?: string;
  readonly failure_kind?: "not_found" | "forbidden" | "changed" | "unavailable";
}

export function selectionMaterialKey(entry: unknown): string {
  if (!entry || typeof entry !== "object") return "";
  if ("ref" in entry && entry.ref && typeof entry.ref === "object") {
    const ref = entry.ref as { subject?: { kind?: string; id?: string }; pin?: unknown; range?: unknown };
    return JSON.stringify([ref.subject?.kind, ref.subject?.id, ref.pin, ref.range ?? null]);
  }
  return "";
}

export function failedMaterialsOf(error: unknown): readonly FailedMaterialItem[] | null {
  if (!error || typeof error !== "object") return null;
  const code = "code" in error && typeof error.code === "string" ? error.code : "";
  const body = "body" in error && error.body && typeof error.body === "object" ? error.body as Record<string, unknown> : null;
  const details = body && "details" in body && body.details && typeof body.details === "object"
    ? body.details as Record<string, unknown>
    : "details" in error && error.details && typeof error.details === "object"
      ? error.details as Record<string, unknown>
      : null;
  const list = details && Array.isArray(details.failed_materials) ? details.failed_materials as FailedMaterialItem[] : null;
  return code === "agent.material_unreadable" && list?.length ? list : null;
}

/** Why one pick could not be read, in the page's words, by its kind. */
export function failedMaterialWhy(item: FailedMaterialItem): string {
  return item.failure_kind === "not_found" ? uiText.text("coding.material.reason.deleted")
    : item.failure_kind === "forbidden" ? uiText.text("coding.material.reason.forbidden")
    : item.failure_kind === "changed" ? uiText.text("coding.error.material-changed")
    : uiText.text("coding.error.material-service");
}

function showMaterialRecovery(page: Page, id: string, failures: readonly FailedMaterialItem[] | null, submitted: readonly unknown[] = []) {
  page.q("[data-coding-composer]").querySelector("[data-coding-material-recovery]")?.remove();
  let bar = page.turns.querySelector<HTMLElement>(":scope > [data-coding-material-recovery]");
  const allChosen = page.s.materialSelections.get(id) || [];
  const keys = new Set(allChosen.map(selectionMaterialKey));
  // Source picks live in the shared composer, not in this saved selection. An error index belongs to the submitted merged list.
  const failed = failures?.map(item => ({ ...item, key: item.key ?? selectionMaterialKey(submitted[item.index ?? -1]) })).filter(item => keys.has(item.key));
  if (!failed?.length) {
    bar?.remove();
    return;
  }
  if (!bar) {
    bar = el("div", "", "coding-material-recovery");
    bar.dataset.codingMaterialRecovery = "";
    page.turns.append(bar);
  }
  const badKeys = new Set(failed.flatMap(item => item.key ? [item.key] : []));
  const keptSelection = allChosen.filter(entry => !badKeys.has(selectionMaterialKey(entry)));
  const items: MwCodingRoundMaterialItem[] = failed.map(item => ({
    state: "failed",
    name: item.title || uiText.text("coding.turn.material"),
    how: failedMaterialWhy(item),
    statusLabel: uiText.text("coding.material.status.unreadable"),
    statusTone: "blocked",
  }));
  // Local UI renders and escapes every value; content sanitization would remove its action bindings.
  bar.innerHTML = renderCodingRoundMaterials({
    title: uiText.text("coding.material.round-title"),
    summaryLabel: uiText.text("coding.material.status.unreadable"),
    summaryTone: "blocked",
    items,
    recovery: {
      tone: "warning",
      title: uiText.text("coding.material.recovery.title"),
      body: uiText.text("coding.material.kept-summary", { kept: keptSelection.length }),
      actions: [
        { label: uiText.text("coding.material.remove-unreadable"), variant: "primary", attrs: { "data-coding-drop-failed-materials": "" } },
        { label: uiText.text("coding.material.pick-another"), variant: "secondary", attrs: { "data-coding-replace-failed-materials": "" } },
      ],
    },
  });
  const drop = bar.querySelector<HTMLButtonElement>("[data-coding-drop-failed-materials]");
  if (drop) {
    page.lifetime.listen(drop, "click", () => {
      page.s.materialSelections.set(id, keptSelection);
      bar?.remove();
      controls(page);
      void page.refs.draft.flush().then(() => {
        page.refs.composer.focus();
      }).catch(error => status(page, { error }));
    });
  }
  const alt = bar.querySelector<HTMLButtonElement>("[data-coding-replace-failed-materials]");
  if (alt) {
    page.lifetime.listen(alt, "click", () => {
      void openMaterials(page);
    });
  }
  page.s.follow.pin();
}

/** One way to start a round, shared by the composer and by continuing from a breakpoint. */
export async function startRound(page: Page, id: string, input: string | MaterialText | undefined, intent: string, modelValue: string, selection: RoundSelection, extra: Record<string, unknown> = {}) {
  const { s } = page, { composerModels } = page.refs, [provider_id, model_id] = JSON.parse(modelValue) as [string, string];
  const task = typeof input === "object" ? input.text : input;
  // A round that carries a digest waits for the model to write it first; say so rather than look stuck.
  if (id === s.current && s.lastData?.next_history?.history === "digest") status(page, uiText.text("coding.digest.writing"));
  let started: (StartedRound & { readonly run?: { readonly ref?: { readonly run_id?: string } } }) | null;
  try {
    started = await page.refs.inputReceipts.start<typeof started>(id, {
      ...extra, task, ...(typeof input === "object" ? noticeFields(input.material_notice_offsets) : {}), intent, provider_id, model_id, ...composerModels.effort(), workspace_id: selection.workspace_id, skills: selection.skills,
      // The naming envelope the Host takes off before Coding reads the request: resending the session's Skills names them (§2.3).
      named_skills: selection.skills,
      ...(selection.action_tools === undefined ? {} : { action_tools: selection.action_tools }),
      mcp_tools: selection.mcp_tools, mcp_sources: selection.mcp_sources, materials: selection.materials, character: selection.character,
      character_skill_ids: s.characterSkills.get(id), ...(intent === "parallel" ? { writer_assignments: selection.writer_assignments } : {}),
      ...(selection.worktree_id ? { worktree_id: selection.worktree_id } : {}),
      ...(selection.images?.length ? { images: selection.images } : {}),
    });
  } catch (error) {
    if (id === s.current) showMaterialRecovery(page, id, failedMaterialsOf(error), selection.materials);
    throw error;
  }
  if (id === s.current) showMaterialRecovery(page, id, null);
  if (id === s.current && started?.run?.ref?.run_id) s.freshRuns?.add(started.run.ref.run_id);
  if (task !== undefined) page.refs.inputEditor.accepted(id, started?.cleared_input_revision, task);
  if (id === s.current) digestNote(page, started);
}

/** The choices the session holds for its next round. */
export function currentSelection(page: Page, id: string): RoundSelection {
  const { s } = page;
  return {
    workspace_id: s.workspaceId, ...(s.worktree ? { worktree_id: s.worktree.worktree_id } : {}), skills: structuredClone(s.methodSelections.get(id) || []), mcp_tools: structuredClone(s.mcpSelections.get(id) || []),
    mcp_sources: structuredClone(s.mcpSourceSelections.get(id) || []), materials: structuredClone(s.materialSelections.get(id) || []),
    character: structuredClone(s.characterSelections.get(id) ?? null), writer_assignments: [],
  };
}

/** Continues an unfinished round (the Host states what already happened) or asks a closed question again; the composer draft stays untouched. */
export async function continueRound(page: Page, runId: string | null, reask?: { readonly run_id: string; readonly pending_id: string }) {
  const { readText, refs, s } = page;
  if (!s.current || sessionSending(page, s.current)) return;
  const id = s.current, modelValue = refs.composerModels.value();
  (s.sendingSessions ??= new Set()).add(id);
  controls(page);
  try {
    if (!s.state.models.some(model => JSON.stringify([model.provider_id, model.model_id]) === modelValue)) throw new Error(readText("coding.model.choose-first"));
    const chosen = s.intent;
    const next: ContinuationRead = reask || runId === null ? { intent: chosen } : await api<ContinuationRead>(page, sessionPath(id, runId) + "/continuation");
    if (s.current !== id) return;
    // A plan round continues on its own graph; everything else starts a fresh round that the Host gives its own record of where the
    // earlier one stopped (`resume: "from-stop"`); its task stays that round's own, read by the server. The rest of a plan runs
    // the way the person picks now: steps left after subtasks (such as running the tests) may need execution rather than another round of parallel writers.
    const intent = next.continue_plan_of && ["execute", "parallel"].includes(chosen) ? chosen : next.intent;
    // A parallel round goes on with the directories it was given; the saved split is what those subtasks used.
    const selection = currentSelection(page, id);
    if (intent === "parallel") selection.writer_assignments = structuredClone(s.configurations.get(id)?.writer_assignments || []);
    await startRound(page, id, undefined, intent, modelValue, selection, { ...(next.continue_plan_of ? { plan_revision: next.plan_revision, plan_version_uuid: next.plan_version_uuid, continue_plan_of: next.continue_plan_of } : {}), ...(next.continued_from ? { continued_from: next.continued_from, resume: "from-stop", ...(next.line ? { continuation_line: next.line } : {}) } : {}), ...(reask ? { reask } : {}) });
    if (!reask) status(page, uiText.text("coding.run.continued"));
    s.follow.resume();
    await refreshState(page);
    await readCurrent(page);
  } catch (error) {
    if (s.current === id) status(page, { error });
  } finally {
    s.sendingSessions?.delete(id);
    controls(page);
  }
}

/** An interrupted round is checked first; only a round whose outcomes are all known is closed and continued. */
export async function recoverAndContinue(page: Page, runId: string) {
  const { lifetime, root, s } = page;
  if (!s.current || sessionSending(page, s.current)) return;
  const id = s.current;
  let recovered = false;
  (s.sendingSessions ??= new Set()).add(id);
  controls(page);
  try {
    const report = await api<RecoveryReport>(page, sessionPath(id) + "/recovery");
    if (!lifetime.alive || s.current !== id) return;
    const entry = report.runs.find(run => run.run_id === runId);
    // The round's subtasks were cut off with it; they are settled together, or a new round would be refused.
    const blocked = report.runs.find(run => !run.can_close);
    if (!entry || blocked || report.blockers.length) {
      root.dataset.codingResults = "true";
      s.recoveryKey = "";
      void readRecovery(page);
      const blockers = report.blockers.length ? report.blockers : (blocked || entry)?.blockers;
      status(page, uiText.text("coding.run.blocked", { reason: blockers?.length ? listArg(blockers) : uiText.text("coding.run.unknown-operations") }), true);
      return;
    }
    for (const run of [...report.runs.filter(item => item.subagent), entry]) {
      if (!lifetime.alive || s.current !== id) return;
      await api(page, sessionPath(id, run.run_id) + "/recover", "POST", { expected_version: run.version });
    }
    if (!lifetime.alive || s.current !== id) return;
    recovered = true;
  } catch (error) {
    if (lifetime.alive && s.current === id) status(page, { error });
  } finally {
    s.sendingSessions?.delete(id);
    controls(page);
  }
  if (recovered && lifetime.alive && s.current === id) await continueRound(page, runId);
}

// Merged from browser/main/returns.ts
/**
 * Sending without a text model (specs/draft-and-return §3.1, §4): 打开模型设置 takes the words of the session on show to the
 * platform's drafts (`composer:<session>`) and asks the settings for a model with the step `send`. Back with a model, the page asks
 * once with the platform's 接着做 prompt and sends only when the person says so; the send asks what it always asks. A trip that ended
 * after the page was rebuilt comes back through `arrived()` the same way. Without words there is no step: the page just reads again.
 * The copy in the drafts is the trip's alone (the composer keeps its own): it goes once the person answers, or at once when the
 * model is not ready. The prompt is the composer form's first row, at the input's width.
 */
const draftKey = (session: string) => "composer:" + session;

export function mountReturns(page: Page): void {
  void page.host.returns.arrived().then(outcome => { if (outcome) void back(page, outcome); }, () => undefined);
}

export async function goForModel(page: Page): Promise<void> {
  const { host, input, refs, s } = page;
  const session = s.current, words = input.value;
  try {
    let carry = {};
    if (session && words.trim()) {
      await refs.draft.flush();
      await host.drafts.write(draftKey(session), words);
      carry = { draft_key: draftKey(session), step: "send" };
    }
    await back(page, await host.returns.go({ kind: "model" }, carry));
  } catch (error) { status(page, { error }); }
}

async function back(page: Page, outcome: UiReturnOutcome): Promise<void> {
  const key = outcome.carry.draft_key ?? "", session = key.startsWith("composer:") ? key.slice("composer:".length) : "";
  const { host, input, q, s } = page;
  if (session && outcome.status !== "ready") { await host.drafts.write(key, null); return; }
  if (outcome.status !== "ready" || outcome.carry.step !== "send" || !session) return;
  const words = await host.drafts.read(key);
  if (!words) return;
  page.root.querySelector("[data-coding-resume]")?.remove();
  const holder = document.createElement("div");
  holder.dataset.codingResume = "";
  holder.innerHTML = renderResumePrompt({ title: uiText.text("coding.resume.model-ready"), body: uiText.text("coding.resume.kept"), resume: uiText.text("coding.resume.send"), dismiss: uiText.text("coding.resume.dismiss") });
  q("[data-coding-composer]").prepend(holder);
  holder.querySelector<HTMLElement>("[data-resume-prompt=resume]")?.focus({ preventScroll: true });
  holder.addEventListener("click", event => {
    const choice = (event.target as Element | null)?.closest<HTMLElement>("[data-resume-prompt]")?.dataset.resumePrompt;
    if (!choice) return;
    holder.remove();
    void host.drafts.write(key, null);
    if (choice !== "resume") return;
    void (async () => {
      if (s.current !== session) await page.refs.hooks.select(page, session);
      if (s.current !== session) return;
      if (!input.value.trim()) { input.value = words; window.molisFit?.(input); input.dispatchEvent(new Event("input", { bubbles: true })); }
      q<HTMLButtonElement>("[data-coding-input] [data-composer-send]").click();
    })().catch((error: unknown) => status(page, { error }));
  });
}
